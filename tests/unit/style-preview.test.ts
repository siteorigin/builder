import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentDefinition, GraphNode, InstanceNode, OwnerRef, ProjectState, StyleScope, StyleValue } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject, generateSiteCss } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { CODE_ROOT_CLASS, overrideClass, pageNodeClass } from '@shared/component-names';
import { repeatedPartList } from '@shared/item-styles';
import { pickGate, sendHeldPicks } from '../../src/renderer/src/lib/pick-gate';
import { MEDIA_QUERIES } from '@shared/styles';
import {
  addStylePreviewPage,
  endPick,
  endPointedPick,
  endStep,
  handOverShown,
  pickRef,
  pointPick,
  previewPick,
  savePick,
  setStylePreviewSink,
  showPick,
  showStep,
  styleStepping,
  stylePreview,
  stylePreviewDecls,
  type StylePick,
  type StyleShow
} from '../../src/renderer/src/lib/style-preview';
import { managedStarter } from './fixtures/agent-designs';

// What is being stepped is the whole editor's: no test leaves a pick up for the next.
afterEach(() => ['a', 'b', 'c', 'd', 's', 't', 'drag', 'shadow', 'colour', 'picture', 'focus'].forEach(endPick));

function heroPage() {
  const state = createStarterState('business', 'Preview', false);
  const page = Object.values(state.pages).find((p) =>
    Object.values(p.nodes).some((n) => n.kind === 'instance' && n.definitionId === 'foundation.hero.split')
  )!;
  const hero = Object.values(page.nodes).find((n) => n.kind === 'instance' && n.definitionId === 'foundation.hero.split') as InstanceNode;
  return { state, owner: { kind: 'page', id: page.id } as OwnerRef, hero };
}

const pick = (state: ProjectState, owner: OwnerRef, nodeId: string, more: Partial<StylePick> = {}): StylePick => ({
  state,
  owner,
  nodeId,
  partId: 'heading',
  scope: 'base',
  property: 'color',
  value: { token: 'color.accent' },
  size: 'desktop',
  ...more
});

function setStyle(
  state: ProjectState,
  owner: OwnerRef,
  nodeId: string,
  property: string,
  value: StyleValue | null,
  scope: StyleScope = 'base',
  partId = 'heading',
  extra: object = {}
) {
  return applyOperations(state, [{ type: 'node.setStyle', owner, nodeId, partId, scope, property, value, ...extra }]).state;
}

/**
 * Every declaration the generated stylesheet gives `selector` exactly (its resting rule, no state, no other class) at
 * `media` (null: outside any query), with whether it is important.
 */
function ruleDecls(state: ProjectState, selector: string, media: string | null): Array<[string, string, boolean]> {
  const css = generateSiteCss(state).replace(/\/\*[\s\S]*?\*\//g, '');
  const out: Array<[string, string, boolean]> = [];
  // Walk the stylesheet's blocks with their @media around them.
  const stack: string[] = [];
  let at = 0;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '{') {
      stack.push(css.slice(at, i).trim());
      at = i + 1;
    } else if (c === '}') {
      const body = css.slice(at, i);
      const inside = stack.pop() ?? '';
      const around = stack.find((x) => x.startsWith('@media'));
      const here = around ? around.replace(/^@media\s*/, '') : null;
      if (inside === selector && here === media && !stack.some((x) => x.startsWith('@container'))) {
        for (const d of body.split(';')) {
          const k = d.indexOf(':');
          if (k <= 0) continue;
          const value = d.slice(k + 1).trim();
          out.push([d.slice(0, k).trim(), value.replace(/\s*!important$/, ''), value.endsWith('!important')]);
        }
      }
      at = i + 1;
    } else if (c === ';' && !stack.length) at = i + 1;
  }
  return out;
}

/** Every declaration the generated stylesheet gives the part's override class at `media` (null: outside any query). */
function savedDecls(state: ProjectState, nodeId: string, partId: string, media: string | null): Array<[string, string]> {
  const cls = overrideClass(nodeId, partId);
  return ruleDecls(state, `.${cls}.${cls}.${cls}`, media).map(([k, v, important]) => {
    // The saved rule is important, as the shown one is.
    expect(important, `${k}: ${v}`).toBe(true);
    return [k, v] as [string, string];
  });
}

describe('style preview: the declarations a pick shows before its save', () => {
  it('shows exactly what the saved stylesheet gives the part, for colour, a text style and a size', () => {
    const { state, owner, hero } = heroPage();
    const cases: Array<[string, StyleValue, StyleScope]> = [
      ['color', { token: 'color.accent' }, 'base'],
      ['color', 'ff0000', 'base'],
      ['textStyle', { token: 'text.h3' }, 'base'],
      ['fontSize', '2.5rem', 'desktop'],
      ['letterSpacing', '0.1em', 'base']
    ];
    for (const [property, value, scope] of cases) {
      const decls = stylePreviewDecls(pick(state, owner, hero.id, { property, value, scope }));
      expect(decls, `${property} ${JSON.stringify(value)}`).not.toBeNull();
      const saved = setStyle(state, owner, hero.id, property, value, scope);
      const written = savedDecls(saved, hero.id, 'heading', scope === 'base' ? null : MEDIA_QUERIES[scope as 'desktop']);
      expect(written.length, `${property}: the saved stylesheet writes it`).toBeGreaterThan(0);
      expect(decls).toEqual(written);
    }
    // A hex colour is shown as the save stores it, with its #.
    expect(stylePreviewDecls(pick(state, owner, hero.id, { value: 'ff0000' }))).toEqual([['color', '#ff0000']]);
    // A text style writes all eight of its outputs, its OpenType features and variable axes among them (#4527).
    expect(stylePreviewDecls(pick(state, owner, hero.id, { property: 'textStyle', value: { token: 'text.h3' } }))?.map(([k]) => k)).toEqual(
      [
        'font-family',
        'font-size',
        'line-height',
        'font-weight',
        'letter-spacing',
        'text-transform',
        'font-feature-settings',
        'font-variation-settings'
      ]
    );
  });

  it('shows nothing early that the save could show differently', () => {
    const { state, owner, hero } = heroPage();
    const base = pick(state, owner, hero.id);
    expect(stylePreviewDecls(base)).not.toBeNull();
    // A state's style, a clear, a property outside colour and type, a missing token, a value the save refuses.
    expect(stylePreviewDecls({ ...base, inState: 'hover' })).toBeNull();
    expect(stylePreviewDecls({ ...base, value: null })).toBeNull();
    expect(stylePreviewDecls({ ...base, property: 'backdropBlur', value: '4px' })).toBeNull();
    expect(stylePreviewDecls({ ...base, property: 'fontFamily', value: 'Georgia' })).toBeNull();
    expect(stylePreviewDecls({ ...base, value: { token: 'color.nope' } })).toBeNull();
    expect(stylePreviewDecls({ ...base, property: 'fontSize', value: 'big' })).toBeNull();
    // A part the component does not declare, a node that is not there, a placement given no part, a design's own styles.
    expect(stylePreviewDecls({ ...base, partId: 'nope' })).toBeNull();
    expect(stylePreviewDecls({ ...base, nodeId: 'missing' })).toBeNull();
    expect(stylePreviewDecls({ ...base, partId: undefined })).toBeNull();
    expect(stylePreviewDecls({ ...base, owner: { kind: 'component', id: hero.definitionId } })).toBeNull();
    // Another size than the one shown, or a container width.
    expect(stylePreviewDecls({ ...base, scope: 'phone' })).toBeNull();
    expect(stylePreviewDecls({ ...base, scope: 'cq-narrow' })).toBeNull();
  });

  it('shows nothing early where another of the part’s styles would win over it', () => {
    const { state, owner, hero } = heroPage();
    // The shown size's own colour beats All sizes.
    let s = setStyle(state, owner, hero.id, 'color', '#00ff00', 'desktop');
    expect(stylePreviewDecls(pick(s, owner, hero.id))).toBeNull();
    // A phone colour does not show at desktop width.
    s = setStyle(state, owner, hero.id, 'color', '#00ff00', 'phone');
    expect(stylePreviewDecls(pick(s, owner, hero.id))).not.toBeNull();
    // A size beside a text style writes the same font-size.
    s = setStyle(state, owner, hero.id, 'fontSize', '3rem');
    expect(stylePreviewDecls(pick(s, owner, hero.id, { property: 'textStyle', value: { token: 'text.h3' } }))).toBeNull();
    // Custom CSS could write anything.
    s = setStyle(state, owner, hero.id, 'customCss', 'color: red;');
    expect(stylePreviewDecls(pick(s, owner, hero.id))).toBeNull();
    // The part's own value of the same property is the one being replaced.
    s = setStyle(state, owner, hero.id, 'color', '#00ff00');
    expect(stylePreviewDecls(pick(s, owner, hero.id))).toEqual([['color', 'var(--so-color-accent)']]);
    // A state's colour (hover, pressed) is as strong and comes later: shown early, the pick could cover it.
    s = setStyle(state, owner, hero.id, 'color', '#00ff00', 'base', 'heading', { state: 'hover' });
    expect(stylePreviewDecls(pick(s, owner, hero.id))).toBeNull();
    // A state's other property does not stand in the way.
    s = setStyle(state, owner, hero.id, 'opacity', 0.5, 'base', 'heading', { state: 'hover' });
    expect(stylePreviewDecls(pick(s, owner, hero.id))).not.toBeNull();
  });

  it('shows nothing early that the component’s own code marks important, or a design converted to code', () => {
    const { state, owner, hero } = heroPage();
    const withSource = (source: string): ProjectState => ({
      ...state,
      components: { ...state.components, [hero.definitionId]: { ...state.components[hero.definitionId], source } }
    });
    const def = state.components[hero.definitionId];
    expect(stylePreviewDecls(pick(withSource(`${def.source}\n<style>.x{color:red !important}</style>`), owner, hero.id))).toBeNull();
    expect(
      stylePreviewDecls(
        pick(withSource(`${def.source}\n<style>.x{font:12px serif !important}</style>`), owner, hero.id, {
          property: 'fontSize',
          value: '2rem'
        })
      )
    ).toBeNull();
    expect(stylePreviewDecls(pick(withSource(`${def.source}\n<p style:color|important={c}>x</p>`), owner, hero.id))).toBeNull();
    // An important background says nothing of the text's colour.
    expect(
      stylePreviewDecls(pick(withSource(`${def.source}\n<style>.x{background:red !important}</style>`), owner, hero.id))
    ).not.toBeNull();
    // A design's own parts, converted to code, keep the design's rules.
    const design = { ...def, id: 'design.hero', kind: 'managed', tree: { nodes: {}, rootIds: [] } } as unknown as ComponentDefinition;
    const converted: ProjectState = {
      ...state,
      components: { ...state.components, [design.id]: design, [hero.definitionId]: { ...def, generatedFrom: design.id } }
    };
    expect(stylePreviewDecls(pick(converted, owner, hero.id))).toBeNull();
  });

  it('finds the placement’s part on the page', () => {
    const { state, owner, hero } = heroPage();
    const def = state.components[hero.definitionId];
    expect(pickRef(owner, hero.id, 'heading', state)).toEqual({
      owner,
      instancePath: [hero.id],
      nodeId: def.parts.heading.nodeId,
      partId: 'heading'
    });
    expect(pickRef(owner, hero.id, 'nope', state)).toBeNull();
  });
});

/** An element's own style, as the Inspector saves one (no part). */
function setOwn(
  state: ProjectState,
  owner: OwnerRef,
  nodeId: string,
  property: string,
  value: StyleValue | null,
  scope: StyleScope = 'base'
) {
  return applyOperations(state, [{ type: 'node.setStyle', owner, nodeId, scope, property, value }]).state;
}

/** The business starter's home page, with an element of its own (a box) and a picture beside its sections. */
function withBox() {
  const { state, owner, hero } = heroPage();
  const page = state.pages[owner.id];
  page.nodes.box = { id: 'box', kind: 'element', tag: 'div', children: [] } as unknown as GraphNode;
  page.nodes.pic = { id: 'pic', kind: 'image', image: { assetId: null, alt: '' } } as unknown as GraphNode;
  // A picture drawn in a clipping box of its own, which the stylesheet lays out as a frame (kept while a state scales it).
  page.nodes.zoomed = {
    id: 'zoomed',
    kind: 'image',
    image: { assetId: null, alt: '' },
    zoomFrame: true,
    styles: { 'base:hover': { scale: 1.1 } }
  } as unknown as GraphNode;
  // A link drawn as a button, which the stylesheet paints through its variables.
  page.nodes.go = {
    id: 'go',
    kind: 'link',
    link: { type: 'url', target: 'https://example.com/' },
    label: 'Go',
    appearance: 'primary'
  } as unknown as GraphNode;
  page.rootIds.push('box', 'pic', 'zoomed', 'go');
  return { state, owner, hero };
}

/** The starter with the hero a design (managed) in place of its code. */
function managedHero() {
  const state = managedStarter();
  const page = Object.values(state.pages).find((p) =>
    Object.values(p.nodes).some((n) => n.kind === 'instance' && state.components[n.definitionId]?.kind === 'managed')
  )!;
  const hero = Object.values(page.nodes).find(
    (n) => n.kind === 'instance' && state.components[n.definitionId]?.kind === 'managed'
  ) as InstanceNode;
  const def = state.components[hero.definitionId];
  const part = Object.keys(def.parts).find((p) => p !== 'root' && def.parts[p].nodeId !== def.tree?.rootIds[0])!;
  return { state, owner: { kind: 'page', id: page.id } as OwnerRef, hero, part };
}

/** A code placement of the starter's with a part repeated once per item of a list (a card of a grid). */
function repeatedPart() {
  const state = createStarterState('business', 'Preview', false);
  for (const page of Object.values(state.pages))
    for (const n of Object.values(page.nodes)) {
      const def = n.kind === 'instance' ? state.components[n.definitionId] : undefined;
      if (def?.kind !== 'code') continue;
      const part = Object.keys(def.parts).find((p) => repeatedPartList(def, p));
      if (part) return { state, owner: { kind: 'page', id: page.id } as OwnerRef, node: n as InstanceNode, part };
    }
  throw new Error('no repeated code part in the starter');
}

describe('style preview: the box’s layout, spacing, size and resting transforms, on every kind of element', () => {
  const at = (scope: StyleScope) => (scope === 'base' ? null : MEDIA_QUERIES[scope as 'desktop']);

  it('shows exactly what the saved stylesheet gives the element, as strong as the saved rule', () => {
    const { state: plain, owner, hero } = withBox();
    // The hero with a style of its root's already, which the page finds its root by (see the code root's own test).
    const state = setStyle(plain, owner, hero.id, 'color', '#102030', 'base', 'root');
    const m = managedHero();
    const r = repeatedPart();
    type Case = [string, ProjectState, OwnerRef, string, string | undefined, string, StyleValue, StyleScope];
    const cases: Case[] = [
      ['a page element', state, owner, 'box', undefined, 'paddingBlockStart', '2rem', 'base'],
      ['a page element at the size shown', state, owner, 'box', undefined, 'gap', '1.5rem', 'desktop'],
      ['a page element', state, owner, 'box', undefined, 'layout', 'row', 'base'],
      ['a page element', state, owner, 'box', undefined, 'justify', 'center', 'base'],
      ['a page element', state, owner, 'box', undefined, 'align', 'center', 'base'],
      ['a page element', state, owner, 'box', undefined, 'width', 'fill', 'base'],
      ['a page element', state, owner, 'box', undefined, 'maxHeight', '40rem', 'base'],
      ['a page element', state, owner, 'box', undefined, 'marginInlineStart', '1rem', 'base'],
      ['a page element', state, owner, 'box', undefined, 'rotate', 5, 'base'],
      ['a page element', state, owner, 'box', undefined, 'scale', 1.1, 'base'],
      ['a code placement’s root', state, owner, hero.id, 'root', 'paddingBlock', '4rem', 'base'],
      ['a code placement’s part', state, owner, hero.id, 'heading', 'maxWidth', '20rem', 'desktop'],
      ['every copy of a code placement’s repeated part', r.state, r.owner, r.node.id, r.part, 'paddingBlock', '1rem', 'base'],
      ['a page picture', state, owner, 'pic', undefined, 'width', 'auto', 'base'],
      ['a page button', state, owner, 'go', undefined, 'color', '#ff0000', 'base'],
      ['a page picture in a frame of its own', state, owner, 'zoomed', undefined, 'width', 'auto', 'base'],
      ['a design’s root', m.state, m.owner, m.hero.id, 'root', 'minHeight', '30rem', 'base'],
      ['a design’s part', m.state, m.owner, m.hero.id, m.part, 'paddingInline', '1rem', 'base']
    ];
    for (const [label, st, own, nodeId, partId, property, value, scope] of cases) {
      const show = stylePreview({ ...pick(st, own, nodeId), partId, property, value, scope });
      expect(show, `${label}: ${property}`).not.toBeNull();
      // Where the page finds the saved rule to hand over to: the size's query, or none for All sizes.
      expect(show!.rule, label).toBe(at(scope));
      const saved = applyOperations(st, [
        { type: 'node.setStyle', owner: own, nodeId, ...(partId ? { partId } : {}), scope, property, value }
      ]).state;
      // What the save adds to the rule (the element may have other styles there already).
      const before = ruleDecls(st, `.${show!.cls}`.repeat(show!.times), at(scope));
      const written = ruleDecls(saved, `.${show!.cls}`.repeat(show!.times), at(scope)).filter(
        ([k, v]) => !before.some(([l, w]) => l === k && w === v)
      );
      expect(written.length, `${label}: the saved stylesheet writes ${property}`).toBeGreaterThan(0);
      expect(
        written.map(([k, v]) => [k, v]),
        `${label}: ${property}`
      ).toEqual(show!.decls);
      expect(
        written.every(([, , important]) => important === show!.important),
        label
      ).toBe(true);
    }
    // How strong each saved rule is: a page element's one class; a code placement's override, three and important; a
    // design's, two.
    const weight = (show: StyleShow | null) => show && [show.cls, show.times, show.important];
    expect(weight(stylePreview({ ...pick(state, owner, 'box'), partId: undefined, property: 'gap', value: '1rem' }))).toEqual([
      pageNodeClass('box'),
      1,
      false
    ]);
    expect(weight(stylePreview({ ...pick(state, owner, hero.id), partId: 'root', property: 'gap', value: '1rem' }))).toEqual([
      overrideClass(hero.id, 'root'),
      3,
      true
    ]);
    expect(weight(stylePreview({ ...pick(m.state, m.owner, m.hero.id), partId: m.part, property: 'gap', value: '1rem' }))).toEqual([
      overrideClass(m.hero.id, m.part),
      2,
      false
    ]);
  });

  it('lays a framed picture out at its content’s width where it is auto, as the stylesheet does', () => {
    const { state, owner } = withBox();
    const auto = (nodeId: string) =>
      stylePreviewDecls({ ...pick(state, owner, nodeId), partId: undefined, property: 'width', value: 'auto' });
    expect(auto('pic')).toEqual([['width', 'auto']]);
    expect(auto('zoomed')).toEqual([['width', 'fit-content']]);
  });

  it('finds a code placement’s root only once it has a style of its own, and the page marks it then, in the editor alone', () => {
    const { state, owner, hero } = withBox();
    const root = (s: ProjectState) => stylePreview({ ...pick(s, owner, hero.id), partId: 'root', property: 'paddingBlock', value: '2rem' });
    // No root style yet: the code is given no class for its root, on the site or in the editor (inspector-states), so
    // nothing marks it there.
    expect(root(state)).toBeNull();
    const styled = setStyle(state, owner, hero.id, 'color', '#102030', 'base', 'root');
    expect(root(styled)).not.toBeNull();
    // Beside the root's own class in the editor's preview; never on the site.
    const files = (instrument: boolean) => [...generateProject(styled, { instrument }).values()];
    expect(files(true).some((f) => f.includes(`${overrideClass(hero.id, 'root')} ${CODE_ROOT_CLASS}`))).toBe(true);
    expect(files(false).some((f) => f.includes(CODE_ROOT_CLASS))).toBe(false);
  });

  it('marks the root of a code placement inside a design beside the design’s own class, in the editor alone', () => {
    const { state, hero } = heroPage();
    // A design with the hero's code placed in it.
    const made = applyOperations(state, [
      { type: 'component.upsert', name: 'Wrapper', properties: {}, nodes: [{ kind: 'element', id: 'root', tag: 'section', children: [] }] }
    ] as never);
    const wrapper = made.results[0].definitionId as string;
    const root = made.state.components[wrapper].tree!.rootIds[0];
    const s = applyOperations(made.state, [
      { type: 'node.insert', owner: { kind: 'component', id: wrapper }, parentId: root, definitionId: hero.definitionId } as never
    ]).state;
    const file = (instrument: boolean) => generateProject(s, { instrument }).get(defFile(s.components[wrapper]))!;
    expect(file(true)).toContain(JSON.stringify(CODE_ROOT_CLASS));
    expect(file(false)).toBeDefined();
    expect(file(false)).not.toContain(CODE_ROOT_CLASS);
  });

  it('starts a shift’s other axis at zero beneath every rule, and lets the two axes of one size compose', () => {
    const { state, owner } = withBox();
    const shift = (st: ProjectState) =>
      stylePreview({ ...pick(st, owner, 'box'), partId: undefined, property: 'translateX', value: '12px' });
    const shown = shift(state)!;
    expect(shown.decls).toEqual([
      ['--_so-translate-x', '12px'],
      ['translate', 'var(--_so-translate-x, 0px) var(--_so-translate-y, 0px)']
    ]);
    expect(shown.base).toEqual([
      ['--_so-translate-x', '0px'],
      ['--_so-translate-y', '0px']
    ]);
    // The other axis at the same size writes the same translate: the shown axis composes with it, as the save does.
    const s = setOwn(state, owner, 'box', 'translateY', '4px');
    expect(shift(s)?.decls).toEqual(shown.decls);
    const written = ruleDecls(setOwn(s, owner, 'box', 'translateX', '12px'), `.${pageNodeClass('box')}`, null).map(([k, v]) => [k, v]);
    expect(written).toEqual(expect.arrayContaining([...shown.decls, ['--_so-translate-y', '4px']]));
  });

  it('shows an offset of a placed box exactly as the stylesheet writes it, and waits for the save under Normal position', () => {
    const { state, owner } = withBox();
    const own = (st: ProjectState, property: string, value: StyleValue) =>
      stylePreview({ ...pick(st, owner, 'box'), partId: undefined, property, value });
    const placed = setOwn(state, owner, 'box', 'position', 'relative');
    for (const [property, value] of [
      ['top', '12px'],
      ['right', '2rem'],
      ['left', '-4%'],
      ['bottom', 'auto']
    ] as const) {
      const show = own(placed, property, value);
      expect(show, property).not.toBeNull();
      const saved = setOwn(placed, owner, 'box', property, value);
      const selector = `.${show!.cls}`.repeat(show!.times);
      const before = ruleDecls(placed, selector, null);
      const written = ruleDecls(saved, selector, null).filter(([k, v]) => !before.some(([l, w]) => l === k && w === v));
      expect(
        written.map(([k, v]) => [k, v]),
        property
      ).toEqual(show!.decls);
      expect(
        written.every(([, , important]) => important === show!.important),
        property
      ).toBe(true);
    }
    // At Normal, with no moving picture, an offset is written as it is, and shows as it is (CSS leaves it idle).
    expect(own(setOwn(state, owner, 'box', 'position', 'static'), 'top', '12px')).not.toBeNull();
  });

  it('waits for the save where the stylesheet writes more, or another of the same styles could win', () => {
    const { state, owner } = withBox();
    const own = (st: ProjectState, property: string, value: StyleValue, nodeId = 'box') =>
      stylePreview({ ...pick(st, owner, nodeId), partId: undefined, property, value });
    // A stack's direction would stay under a grid shown over it, where the save drops it; a row writes as much.
    let s = setOwn(state, owner, 'box', 'layout', 'stack');
    expect(own(s, 'layout', 'grid')).toBeNull();
    expect(own(s, 'layout', 'row')).not.toBeNull();
    // A layout where the element is hidden at some size: the stylesheet writes that display from it.
    s = setOwn(state, owner, 'box', 'hidden', true, 'phone');
    expect(own(s, 'layout', 'row')).toBeNull();
    expect(own(s, 'paddingBlockStart', '1rem')).not.toBeNull();
    // A gap over the element's own row gap, which the same rule writes after it.
    s = setOwn(state, owner, 'box', 'rowGap', '1rem');
    expect(own(s, 'gap', '2rem')).toBeNull();
    expect(own(s, 'columnGap', '2rem')).not.toBeNull();
    // Block padding where the size shown has its own start padding.
    s = setOwn(state, owner, 'box', 'paddingBlockStart', '1rem', 'desktop');
    expect(own(s, 'paddingBlock', '2rem')).toBeNull();
    expect(own(s, 'paddingInline', '2rem')).not.toBeNull();
    // Custom CSS could write anything.
    s = setOwn(state, owner, 'box', 'customCss', 'outline: 1px solid;');
    expect(own(s, 'paddingInline', '2rem')).toBeNull();
    // A list's structure and a slot take no styles of their own; a node that is not there shows nothing.
    expect(own(state, 'gap', '1rem', 'missing')).toBeNull();
    // A design's part one card styles on its own: that card's rule outranks the shared one.
    const m = managedHero();
    const node = m.state.pages[m.owner.id].nodes[m.hero.id] as InstanceNode;
    node.itemOverrides = { [m.part]: { items: { a: { base: { color: '#ff0000' } } } } } as unknown as InstanceNode['itemOverrides'];
    expect(stylePreview({ ...pick(m.state, m.owner, m.hero.id), partId: m.part, property: 'gap', value: '1rem' })).toBeNull();
  });
});

describe('style preview: backgrounds, borders, corners and shadows', () => {
  const own = (st: ProjectState, owner: OwnerRef, property: string, value: StyleValue, nodeId = 'box') =>
    stylePreview({ ...pick(st, owner, nodeId), partId: undefined, property, value });

  it('shows exactly what the saved stylesheet gives the element', () => {
    const { state: plain, owner, hero } = withBox();
    const state = setStyle(plain, owner, hero.id, 'color', '#102030', 'base', 'root');
    const m = managedHero();
    const values: Array<[string, StyleValue]> = [
      ['background', 'ff0000'],
      ['background', { token: 'color.accent' }],
      ['background', { token: 'color.accent', alpha: 0.5 }],
      ['background', 'linear-gradient(135deg, #ff0000 0%, #0000ff 100%)'],
      ['border', '2px dashed #ff0000'],
      ['borderBlockStart', '1px solid currentcolor'],
      ['borderBlockEnd', '3px double var(--so-color-accent)'],
      ['borderInlineStart', '4px solid rgb(0 0 0 / 0.5)'],
      ['borderInlineEnd', '1px dotted #000000'],
      ['radius', '12px'],
      ['radiusStartStart', '4px'],
      ['radiusStartEnd', '4px'],
      ['radiusEndStart', '4px'],
      ['radiusEndEnd', '4px'],
      ['shadow', '0px 4px 12px 0px rgb(0 0 0 / 0.15), inset 0px 0px 2px #000000'],
      ['shadow', 'none']
    ];
    const targets: Array<[string, ProjectState, OwnerRef, string, string | undefined]> = [
      ['a page element', state, owner, 'box', undefined],
      ['a page button', state, owner, 'go', undefined],
      ['a code placement’s root', state, owner, hero.id, 'root'],
      ['a design’s part', m.state, m.owner, m.hero.id, m.part]
    ];
    for (const [label, st, at, nodeId, partId] of targets)
      for (const [property, value] of values) {
        const words = `${label}: ${property} ${JSON.stringify(value)}`;
        const show = stylePreview({ ...pick(st, at, nodeId), partId, property, value });
        expect(show, words).not.toBeNull();
        const saved = applyOperations(st, [
          { type: 'node.setStyle', owner: at, nodeId, ...(partId ? { partId } : {}), scope: 'base', property, value }
        ]).state;
        const selector = `.${show!.cls}`.repeat(show!.times);
        const before = ruleDecls(st, selector, null);
        const written = ruleDecls(saved, selector, null).filter(([k, v]) => !before.some(([l, w]) => l === k && w === v));
        expect(
          written.map(([k, v]) => [k, v]),
          words
        ).toEqual(show!.decls);
        expect(
          written.every(([, , important]) => important === show!.important),
          words
        ).toBe(true);
      }
    // A link or button paints its background through its variables, its own hover colour left to the theme.
    expect(own(state, owner, 'background', '#ff0000', 'go')?.decls).toEqual([
      ['--so-btn-bg', '#ff0000'],
      ['--so-btn-bg-hover', 'initial']
    ]);
    // Replacing its own background, as a button's second pick does.
    const painted = setOwn(state, owner, 'go', 'background', '#00ff00');
    expect(own(painted, owner, 'background', '#ff0000', 'go')).not.toBeNull();
  });

  it('waits for the save where another style of the same box could win, on either side of a shorthand', () => {
    const { state, owner } = withBox();
    const at = (s: ProjectState, property: string, value: StyleValue, nodeId = 'box') => own(s, owner, property, value, nodeId);
    let s = setOwn(state, owner, 'box', 'borderBlockStart', '1px solid #000000');
    expect(at(s, 'border', '2px solid #ff0000')).toBeNull();
    expect(at(s, 'borderBlockEnd', '2px solid #ff0000')).not.toBeNull();
    expect(at(s, 'radius', '4px')).not.toBeNull();
    // A side is written after the whole border in its rule, and a size's rule after All sizes': it shows over either.
    s = setOwn(state, owner, 'box', 'border', '1px solid #000000');
    expect(at(s, 'borderInlineStart', '2px solid #ff0000')).not.toBeNull();
    expect(at(s, 'border', '2px solid #ff0000')).not.toBeNull();
    const side = { ...pick(s, owner, 'box'), partId: undefined, property: 'borderBlockStart', value: '6px solid #ff0000' };
    expect(stylePreview({ ...side, scope: 'desktop' })).not.toBeNull();
    // So does a size's own value of the same style over All sizes'.
    expect(stylePreview({ ...side, property: 'border', scope: 'desktop' })).not.toBeNull();
    // Not a size's whole border over a side for All sizes: the size's rule comes later.
    s = setOwn(state, owner, 'box', 'border', '1px solid #000000', 'desktop');
    expect(at(s, 'borderBlockStart', '2px solid #ff0000')).toBeNull();
    s = setOwn(state, owner, 'box', 'radius', '2px');
    expect(at(s, 'radiusEndEnd', '8px')).not.toBeNull();
    s = setOwn(state, owner, 'box', 'radiusEndEnd', '0px');
    expect(at(s, 'radius', '8px')).toBeNull();
    expect(at(s, 'radiusStartStart', '8px')).not.toBeNull();
    // The drawn underline is painted with background longhands, which the shorthand resets.
    s = setOwn(state, owner, 'box', 'underlineReveal', 'shown');
    expect(at(s, 'background', '#ff0000')).toBeNull();
    // A hover background comes after the resting one, on a box and through a button's variables alike.
    s = applyOperations(state, [
      { type: 'node.setStyle', owner, nodeId: 'box', scope: 'base', property: 'background', value: '#000000', state: 'hover' },
      { type: 'node.setStyle', owner, nodeId: 'go', scope: 'base', property: 'background', value: '#ff0000', state: 'hover' }
    ]).state;
    expect(at(s, 'background', '#ff0000')).toBeNull();
    expect(at(s, 'background', '#ff0000', 'go')).toBeNull();
    expect(at(s, 'shadow', 'none')).not.toBeNull();
  });

  it('paints a picture again under a background where the rule can carry one, as the stylesheet does', () => {
    const { state, owner } = withBox();
    const picture = { layers: [{ type: 'image', assetId: 'photo' }] };
    (state.pages[owner.id].nodes.box as { styles?: object }).styles = { phone: { backgroundImage: picture } };
    const paints = (show: StyleShow | null) => show?.decls.map(([k]) => k);
    const painted = ['background', 'background-image', 'background-size', 'background-position', 'background-repeat'];
    const show = own(state, owner, 'background', '#ff0000');
    expect(paints(show)).toEqual(painted);
    // Read back from one rule, a shorthand under longhands says nothing: the page compares what it shows instead.
    expect(show).not.toHaveProperty('rule');
    const saved = setOwn(state, owner, 'box', 'background', '#ff0000');
    expect(
      ruleDecls(saved, `.${show!.cls}`, null)
        .filter(([k]) => painted.includes(k))
        .map(([k, v]) => [k, v])
    ).toEqual(show!.decls);
    expect(own(state, owner, 'radius', '4px')).toHaveProperty('rule', null);
    // A design's own picture on the part, under a placement's colour.
    const m = managedHero();
    const def = m.state.components[m.hero.definitionId];
    const node = def.tree!.nodes[def.parts[m.part].nodeId] as { styles?: object };
    node.styles = { ...node.styles, base: { backgroundImage: picture } };
    expect(
      paints(stylePreview({ ...pick(m.state, m.owner, m.hero.id), partId: m.part, property: 'background', value: '#ff0000' }))
    ).toEqual(painted);
    // A layer fixed as the page scrolls (#4602): its scrolling is painted again too, as the stylesheet does.
    (state.pages[owner.id].nodes.box as { styles?: object }).styles = {
      phone: { backgroundImage: { layers: [{ type: 'image', assetId: 'photo', attachment: 'fixed' }] } }
    };
    const fixed = own(state, owner, 'background', '#ff0000');
    expect(paints(fixed)).toEqual([...painted, 'background-attachment']);
    // A clip of its own alone paints the background again too, as the stylesheet does.
    (state.pages[owner.id].nodes.box as { styles?: object }).styles = { phone: { backgroundClip: 'padding-box' } };
    expect(paints(own(state, owner, 'background', '#ff0000'))).toEqual(expect.arrayContaining(painted));
    // A rule whose own layers are an empty stack waits for its save: the stylesheet writes the stack after the colour.
    (state.pages[owner.id].nodes.box as { styles?: object }).styles = { base: { backgroundImage: { layers: [] } } };
    expect(own(state, owner, 'background', 'linear-gradient(#000, #fff)')).toBeNull();
    (state.pages[owner.id].nodes.box as { styles?: object }).styles = {
      phone: { backgroundImage: { layers: [{ type: 'image', assetId: 'photo', attachment: 'fixed' }] } }
    };
    const savedFixed = setOwn(state, owner, 'box', 'background', '#ff0000');
    expect(
      ruleDecls(savedFixed, `.${fixed!.cls}`, null)
        .filter(([k]) => k.startsWith('background'))
        .map(([k, v]) => [k, v])
    ).toEqual(fixed!.decls);
  });

  it('copies a border for a hovered secondary button where the stylesheet does', () => {
    const { state, owner, hero } = withBox();
    const edge = (property: string, value: StyleValue, nodeId: string) => own(state, owner, property, value, nodeId)?.edge;
    expect(edge('border', '2px solid #ff0000', 'go')).toBe(true);
    expect(edge('radius', '4px', 'go')).toBeUndefined();
    expect(edge('border', '2px solid #ff0000', 'box')).toBeUndefined();
    // A code part may draw a button.
    expect(stylePreview(pick(state, owner, hero.id, { property: 'border', value: '2px solid #ff0000' }))?.edge).toBe(true);
    const saved = setOwn(state, owner, 'go', 'border', '2px solid #ff0000');
    const cls = pageNodeClass('go');
    expect(ruleDecls(saved, `.${cls}:is(a, button).so-btn--secondary:where(:hover)`, null).map(([k, v]) => [k, v])).toEqual([
      ['border', '2px solid #ff0000']
    ]);
  });

  it('waits for the save where the component’s code marks a part of the box important', () => {
    const { state, owner, hero } = heroPage();
    const def = state.components[hero.definitionId];
    const marked = (css: string): ProjectState => ({
      ...state,
      components: { ...state.components, [def.id]: { ...def, source: `${def.source}\n<style>.x{${css} !important}</style>` } }
    });
    const at = (s: ProjectState, property: string, value: StyleValue) => stylePreviewDecls(pick(s, owner, hero.id, { property, value }));
    expect(at(marked('border-top-color:red'), 'border', '1px solid #000000')).toBeNull();
    expect(at(marked('border-top-color:red'), 'borderBlockEnd', '1px solid #000000')).not.toBeNull();
    expect(at(marked('border-top-left-radius:0'), 'radius', '4px')).toBeNull();
    expect(at(marked('background-color:red'), 'background', '#000000')).toBeNull();
    expect(at(marked('background-color:red'), 'shadow', 'none')).not.toBeNull();
  });
});

describe('style preview: handed to its save', () => {
  function sink() {
    const calls: unknown[][] = [];
    let shows = true;
    setStylePreviewSink({
      show: (...a) => (calls.push(['show', ...a]), shows),
      handoff: (...a) => void calls.push(['handoff', ...a]),
      clear: (...a) => void calls.push(['clear', ...a])
    });
    return { calls, refuse: () => (shows = false) };
  }
  const ref = { owner: { kind: 'page', id: 'p' } as OwnerRef, instancePath: ['h'], nodeId: 'n', partId: 'heading' };
  const decls: Array<[string, string]> = [['color', 'red']];
  /** A pick as stylePreview gives one, of a part's styles. */
  const on = (r: typeof ref | null, d: Array<[string, string]> = decls): StyleShow | null =>
    r && { ref: r, target: `page:p/h/${r.partId}`, decls: d, base: [], times: 3, important: true, cls: `so-o-h-${r.partId}`, rule: null };

  it('holds a background back while a picture of the element is still on its way', async () => {
    const { calls } = sink();
    const { state, owner } = withBox();
    const at = (property: string, value: StyleValue | null, scope: StyleScope = 'base'): StylePick => ({
      ...pick(state, owner, 'box'),
      partId: undefined,
      property,
      value,
      scope
    });
    let answer: (v: unknown) => void = () => {};
    savePick(
      'picture',
      () => at('backgroundImage', { layers: [{ type: 'image', assetId: 'photo' }] } as unknown as StyleValue, 'phone'),
      () => new Promise((r) => (answer = r))
    );
    expect(showPick('colour', at('background', '#ff0000'))).toBeNull();
    expect(showPick('shadow', at('shadow', 'none'))).not.toBeNull();
    answer({ ok: true, revision: 1 });
    await Promise.resolve();
    await Promise.resolve();
    expect(showPick('colour', at('background', '#ff0000'))).not.toBeNull();
    endPick('colour');
    endPick('shadow');
    expect(calls.length).toBeGreaterThan(0);
  });

  it('takes a dragged step off when the next cannot be shown exactly, and leaves one waiting on its own save (#5204)', async () => {
    const { calls } = sink();
    const { state, owner } = withBox();
    const at = (property: string, value: StyleValue): StylePick => ({ ...pick(state, owner, 'box'), partId: undefined, property, value });
    const cleared = () => calls.filter((c) => c[0] === 'clear' && c[1] === 'drag').length;
    showStep('drag', at('opacity', 0.5));
    expect(calls.some((c) => c[0] === 'show' && c[1] === 'drag')).toBe(true);
    // A step the canvas cannot show exactly: the one showing comes off, so the page shows what is saved.
    showStep('drag', at('display', 'grid'));
    expect(cleared()).toBe(1);
    // A step waiting on a save that writes after it (a picture set under the background) leaves the one showing.
    showStep('drag', at('background', '#ff0000'));
    let answer: (v: unknown) => void = () => {};
    savePick(
      'picture',
      () => ({ ...at('backgroundImage', { layers: [{ type: 'image', assetId: 'photo' }] } as unknown as StyleValue), scope: 'phone' }),
      () => new Promise((r) => (answer = r))
    );
    const before = cleared();
    showStep('drag', at('background', '#0000ff'));
    expect(cleared()).toBe(before);
    answer({ ok: true, revision: 2 });
    await Promise.resolve();
    endPick('picture');
    endPick('drag');
  });

  it('hands the pick to the revision its save made, and ends it when the save is refused or fails', async () => {
    const { calls } = sink();
    // Four controls, each of a part of its own.
    const of = (p: string) => ({ ...ref, partId: p });
    previewPick('a', on(of('a')), '(min-width: 1024px)')!({ ok: true, revision: 7 });
    previewPick('b', on(of('b')), '(min-width: 1024px)')!(null);
    previewPick('c', on(of('c')), '(min-width: 1024px)')!(Promise.reject(new Error('x')));
    previewPick('d', on(of('d')), '(min-width: 1024px)')!({ ok: false, revision: 3 });
    await new Promise((r) => setTimeout(r));
    const [a, b, c, d] = calls.filter((x) => x[0] === 'show').map((x) => x[2]);
    expect(calls.filter((x) => x[0] !== 'show').sort((x, y) => String(x[1]).localeCompare(String(y[1])))).toEqual([
      ['handoff', 'a', a, 7],
      ['clear', 'b', b],
      ['clear', 'c', c],
      ['clear', 'd', d]
    ]);
    setStylePreviewSink(null);
  });

  it('takes a control’s pick off the canvas when its save cannot show early, and only the pick it shows', async () => {
    const { calls } = sink();
    previewPick('a', on(ref), '(min-width: 1024px)');
    const [first] = calls.filter((x) => x[0] === 'show').map((x) => x[2]);
    endPick('a');
    expect(calls.at(-1)).toEqual(['clear', 'a', first]);
    // Nothing shown for it any more: nothing to clear.
    const before = calls.length;
    endPick('a');
    endPick('b');
    expect(calls.length).toBe(before);
    // A pick handed to its save is no longer the control's to clear.
    previewPick('a', on(ref), '(min-width: 1024px)')!({ ok: true, revision: 3 });
    await new Promise((r) => setTimeout(r));
    const n = calls.length;
    endPick('a');
    expect(calls.length).toBe(n);
    setStylePreviewSink(null);
  });

  it('shows nothing over another control’s pick of the part still on its way that writes the same CSS', async () => {
    const { calls } = sink();
    const media = '(min-width: 1024px)';
    const transform = previewPick('t', on(ref, [['text-transform', 'uppercase']]), media)!;
    // A text style writes text-transform too: which wins is the stylesheet's order, the generator's to say.
    expect(
      previewPick(
        's',
        on(ref, [
          ['font-size', '30px'],
          ['text-transform', 'none']
        ]),
        media
      )
    ).toBeNull();
    // A colour writes nothing the transform does.
    expect(previewPick('c', on(ref, [['color', 'red']]), media)).not.toBeNull();
    // Another part is another matter.
    expect(previewPick('s', on({ ...ref, partId: 'lede' }, [['text-transform', 'none']]), media)).not.toBeNull();
    // Once the transform's save is answered, the project has it and eligibility judges the text style.
    transform({ ok: true, revision: 4 });
    await new Promise((r) => setTimeout(r));
    expect(
      previewPick(
        's',
        on(ref, [
          ['font-size', '30px'],
          ['text-transform', 'none']
        ]),
        media
      )
    ).not.toBeNull();
    expect(calls.filter((x) => x[0] === 'show').length).toBe(4);
    setStylePreviewSink(null);
  });

  it('hands a colour step shown as it was picked over to that step’s save, sent ahead of another edit', async () => {
    const { calls } = sink();
    // Shown as picked (the picker's preview), its save held for the one before.
    previewPick('c', on(ref), '(min-width: 1024px)');
    const [n] = calls.filter((x) => x[0] === 'show').map((x) => x[2]);
    handOverShown('c', Promise.resolve({ ok: true, revision: 11 }));
    await new Promise((r) => setTimeout(r));
    expect(calls.at(-1)).toEqual(['handoff', 'c', n, 11]);
    // Refused: taken off.
    previewPick('c', on(ref), '(min-width: 1024px)');
    const m = calls.at(-1)![2];
    handOverShown('c', Promise.resolve(null));
    await new Promise((r) => setTimeout(r));
    expect(calls.at(-1)).toEqual(['clear', 'c', m]);
    // Nothing shown: nothing handed over.
    const k = calls.length;
    handOverShown('c', Promise.resolve({ ok: true, revision: 12 }));
    await new Promise((r) => setTimeout(r));
    expect(calls.length).toBe(k);
    setStylePreviewSink(null);
  });

  it('hands a held colour step’s save only a step dragged, never a colour chosen since, which its own save takes', async () => {
    const { calls } = sink();
    const { state, owner, hero } = heroPage();
    const blue = pick(state, owner, hero.id, { value: '#0000ff' });
    const red = { ...blue, value: '#ff0000' };
    // A step of a drag, shown as it was picked, its save held for the one before it.
    showPick('c', red);
    // Then a colour chosen from the list: shown for its own save, which first sends the held step (see pick-gate).
    savePick(
      'c',
      () => blue,
      () => {
        savePick(
          'c',
          () => red,
          () => Promise.resolve({ ok: true, revision: 1 })
        );
        return Promise.resolve({ ok: true, revision: 2 });
      }
    );
    await new Promise((r) => setTimeout(r));
    const shows = calls.filter((x) => x[0] === 'show').map((x) => x[2]);
    expect(shows.length).toBe(2);
    // The colour chosen is handed to its own save's revision, never to the held step's.
    expect(calls.filter((x) => x[0] !== 'show')).toEqual([['handoff', 'c', shows[1], 2]]);
    setStylePreviewSink(null);
  });

  it('keeps a newer pick showing while a held colour step goes ahead of its save, whenever the gate sends that step', async () => {
    const { calls } = sink();
    const { state, owner, hero } = heroPage();
    const colour = (value: string) => () => pick(state, owner, hero.id, { value });
    let first: (r: unknown) => void = () => {};
    const gate = pickGate();
    // A drag's first step saving, its next shown as it was picked and held behind it.
    gate.pick(() => savePick('c', colour('#0000ff'), () => new Promise((r) => (first = r))));
    showPick('c', colour('#ff0000')());
    gate.pick(() => savePick('c', colour('#ff0000'), () => Promise.resolve({ ok: true, revision: 5 })));
    // A colour typed for the same control, shown for its own save, which goes out once the edits ahead of it have.
    savePick('c', colour('#00ff00'), () => {
      return Promise.resolve().then(() => {
        sendHeldPicks();
        return { ok: true, revision: 9 };
      });
    });
    await new Promise((r) => setTimeout(r));
    const shows = calls.filter((x) => x[0] === 'show').map((x) => x[2]);
    // Blue, the red step, green: the held red step's save shows nothing over green.
    expect(shows.length).toBe(3);
    expect(calls.filter((x) => x[0] === 'handoff')).toEqual([['handoff', 'c', shows[2], 9]]);
    first({ ok: true, revision: 4 });
    await new Promise((r) => setTimeout(r));
    setStylePreviewSink(null);
  });

  it('waits for its save while an earlier save whose rule comes after its own, writing the same CSS, is on its way', async () => {
    const { calls } = sink();
    const { state, owner } = withBox();
    const at = (more: Partial<StylePick>) => () =>
      ({ ...pick(state, owner, 'box'), partId: undefined, property: 'width', ...more }) as StylePick;
    const shows = () => calls.filter((x) => x[0] === 'show').length;
    const tick = () => new Promise((r) => setTimeout(r));
    const later: Array<(r: unknown) => void> = [];
    const pending = () => new Promise((r) => later.push(r));
    const answered = () => Promise.resolve({ ok: true, revision: 9 });
    const answer = async (revision: number) => {
      for (const r of later.splice(0)) r({ ok: true, revision });
      await tick();
    };

    // Desktop's width on its way: an All sizes width, judged without it, waits (Desktop's rule comes after), and leaves
    // the Desktop pick showing for its own save; other CSS shows, as does the same control at the same size.
    savePick('d', at({ value: '520px', scope: 'desktop' }), pending);
    expect(shows()).toBe(1);
    savePick('d', at({ value: '300px' }), answered);
    expect(shows()).toBe(1);
    expect(calls.filter((x) => x[0] === 'clear')).toEqual([]);
    await tick();
    savePick('m', at({ property: 'minWidth', value: '200px', scope: 'desktop' }), answered);
    await tick();
    savePick('d', at({ value: '540px', scope: 'desktop' }), answered);
    expect(shows()).toBe(3);
    await answer(2);

    // All sizes' width on its way: a Desktop width from the same control comes after it, and shows.
    savePick('a', at({ value: '300px' }), pending);
    expect(shows()).toBe(4);
    savePick('a', at({ value: '560px', scope: 'desktop' }), answered);
    expect(shows()).toBe(5);
    await answer(3);

    // A Desktop width cleared, on its way, takes away only the width it wrote: padding shows.
    const sized = setOwn(state, owner, 'box', 'width', '500px', 'desktop');
    savePick('d', at({ state: sized, value: null, scope: 'desktop' }), pending);
    const before = shows();
    savePick('p', at({ state: sized, property: 'paddingBlockStart', value: '1rem' }), answered);
    expect(shows()).toBe(before + 1);
    await answer(4);

    // A hover colour on its way, never shown itself: the resting colour waits, since the hover rule comes after it.
    savePick('c', at({ property: 'color', value: '#ff0000', inState: 'hover' }), pending);
    savePick('c', at({ property: 'color', value: '#00ff00' }), answered);
    expect(shows()).toBe(before + 1);
    await answer(5);

    // A Desktop hover opacity on its way: its rule never applies at a phone-sized canvas, so a resting opacity shows.
    let now = shows();
    savePick('o', at({ property: 'opacity', value: 0.5, scope: 'desktop', inState: 'hover' }), pending);
    savePick('o', at({ property: 'opacity', value: 0.8, size: 'phone' }), answered);
    expect(shows()).toBe(now + 1);
    await answer(6);

    // Another style of a picture on its way can change the frame its Auto width is written for: Auto waits, a length
    // does not.
    now = shows();
    savePick('po', at({ nodeId: 'pic', property: 'opacity', value: 0.5 }), pending);
    savePick('pw', at({ nodeId: 'pic', value: 'auto' }), answered);
    expect(shows()).toBe(now + 1);
    savePick('pw', at({ nodeId: 'pic', value: '300px' }), answered);
    expect(shows()).toBe(now + 2);
    await answer(7);

    // A save made while the AI works is never shown, and is still waited on.
    now = shows();
    savePick('d', at({ value: '580px', scope: 'desktop', quiet: true }), pending);
    savePick('a', at({ value: '340px' }), answered);
    expect(shows()).toBe(now);
    await answer(8);
    // Every save answered: picks show again, Auto width included.
    savePick('a', at({ value: '360px' }), answered);
    savePick('pw', at({ nodeId: 'pic', value: 'auto' }), answered);
    expect(shows()).toBe(now + 2);
    await tick();
    setStylePreviewSink(null);
  });

  it('lets a pick whose save never answers go when the page does, and stops waiting on that save', () => {
    vi.useFakeTimers();
    try {
      const { calls } = sink();
      const { state, owner } = withBox();
      const at = (more: Partial<StylePick>) => () =>
        ({ ...pick(state, owner, 'box'), partId: undefined, property: 'width', ...more }) as StylePick;
      const shows = () => calls.filter((x) => x[0] === 'show').length;
      savePick('d', at({ value: '520px', scope: 'desktop' }), () => new Promise(() => {}));
      expect(shows()).toBe(1);
      savePick('a', at({ value: '300px' }), () => Promise.resolve({ ok: true, revision: 3 }));
      expect(shows()).toBe(1);
      vi.advanceTimersByTime(15000);
      savePick('a', at({ value: '300px' }), () => Promise.resolve({ ok: true, revision: 4 }));
      expect(shows()).toBe(2);
    } finally {
      vi.useRealTimers();
      setStylePreviewSink(null);
    }
  });

  it('shows nothing without a canvas to show it, or one that cannot now', () => {
    setStylePreviewSink(null);
    expect(previewPick('a', on(ref), '(min-width: 1024px)')).toBeNull();
    const { refuse } = sink();
    refuse();
    expect(previewPick('a', on(ref), '(min-width: 1024px)')).toBeNull();
    expect(previewPick('a', on(null), '(min-width: 1024px)')).toBeNull();
    setStylePreviewSink(null);
  });
});

describe('style preview: an option pointed at before it is chosen (#4594)', () => {
  const media = MEDIA_QUERIES.desktop;
  function sink() {
    const calls: unknown[][] = [];
    setStylePreviewSink({
      show: (...a) => (calls.push(['show', ...a]), true),
      handoff: (...a) => void calls.push(['handoff', ...a]),
      clear: (...a) => void calls.push(['clear', ...a])
    });
    return calls;
  }

  it('shows under its own id, as pointed, without keeping the control’s own save waiting, and comes off by its number', () => {
    const { state, owner, hero } = heroPage();
    const calls = sink();
    pointPick('x', pick(state, owner, hero.id));
    expect(calls).toHaveLength(1);
    const [, id, n, shown, at, pointed] = calls[0];
    expect([id, at, pointed]).toEqual(['point:x', media, true]);
    expect(shown).toEqual(stylePreview(pick(state, owner, hero.id)));
    // The choice of the same option shows as its own pick at once: nothing waits on the one pointed at.
    expect(previewPick('x', stylePreview(pick(state, owner, hero.id)), media)).not.toBeNull();
    endPick('x');
    endPointedPick();
    expect(calls.at(-1)).toEqual(['clear', 'point:x', n]);
    endPointedPick();
    expect(calls.filter((c) => c[0] === 'clear')).toHaveLength(2);
    setStylePreviewSink(null);
  });

  it('replaces another control’s option, and shows nothing where choosing it could not show either', async () => {
    const { state, owner, hero } = heroPage();
    const calls = sink();
    pointPick('x', pick(state, owner, hero.id));
    const [, , first] = calls[0];
    pointPick('y', pick(state, owner, hero.id, { value: { token: 'color.brand' } }));
    expect(calls[1]).toEqual(['clear', 'point:x', first]);
    endPointedPick();
    // Another control's pick of the same CSS, on its way to its save: a choice here would wait, so nothing is pointed.
    const saved = previewPick('other', stylePreview(pick(state, owner, hero.id, { value: { token: 'color.brand' } })), media)!;
    const before = calls.length;
    pointPick('x', pick(state, owner, hero.id));
    expect(calls.length).toBe(before);
    saved({ ok: true, revision: 2 });
    await new Promise((r) => setTimeout(r));
    pointPick('x', pick(state, owner, hero.id));
    expect(calls.at(-1)?.[1]).toBe('point:x');
    endPointedPick();
    setStylePreviewSink(null);
  });

  it('tells the next canvas to take off an option let go while there was none', () => {
    const { state, owner, hero } = heroPage();
    sink();
    pointPick('x', pick(state, owner, hero.id));
    setStylePreviewSink(null);
    endPointedPick();
    const calls = sink();
    expect(calls).toEqual([['clear', 'point:x', expect.any(Number)]]);
    setStylePreviewSink(null);
  });
});

describe('style preview: a picture’s focus, on the canvas and on Compare sizes’ pages (#6935)', () => {
  /** A page shown: what it was told, as [kind, control, ...]. */
  const page = () => {
    const calls: unknown[][] = [];
    return {
      calls,
      sink: {
        show: (id: string, seq: number, p: StyleShow, media: string) => (calls.push(['show', id, seq, p.decls, media]), true),
        handoff: (id: string, seq: number, revision: number) => void calls.push(['handoff', id, seq, revision]),
        clear: (id: string, seq: number) => void calls.push(['clear', id, seq])
      }
    };
  };
  /** The canvas at `canvas`, with a page beside it at each size, and a focus step of the picture at `scope`. */
  function setup(canvas: StylePick['size'] = 'desktop') {
    const { state, owner } = withBox();
    const main = page();
    const beside = { desktop: page(), tablet: page(), phone: page() };
    setStylePreviewSink(main.sink);
    const stops = (['desktop', 'tablet', 'phone'] as const).map((size) => addStylePreviewPage(size, beside[size].sink));
    const focus = (value: string | null, more: Partial<StylePick> = {}, s: ProjectState = state): StylePick => ({
      ...pick(s, owner, 'pic'),
      partId: undefined,
      property: 'objectPosition',
      value,
      size: canvas,
      ...more
    });
    const done = () => {
      endPick('focus');
      stops.forEach((stop) => stop());
      setStylePreviewSink(null);
    };
    return { state, owner, main, beside, stops, focus, done };
  }
  const shows = (p: ReturnType<typeof page>) => p.calls.filter((c) => c[0] === 'show').map((c) => [c[3], c[4]]);
  const at = (value: string): Array<[string, string]> => [['object-position', value]];

  it('shows a step on the canvas and on every size it reaches, each at its own width', () => {
    const { main, beside, focus, done } = setup();
    showStep('focus', focus('30% 60%'));
    expect(shows(main)).toEqual([[at('30% 60%'), MEDIA_QUERIES.desktop]]);
    for (const size of ['desktop', 'tablet', 'phone'] as const)
      expect(shows(beside[size]), size).toEqual([[at('30% 60%'), MEDIA_QUERIES[size]]]);
    // Let go where it began, or called off: every page is told.
    showStep('focus', focus('31% 60%'));
    const seq = main.calls.at(-1)![2];
    endStep('focus');
    for (const p of [main, beside.desktop, beside.tablet, beside.phone]) {
      expect(shows(p).at(-1)?.[0]).toEqual(at('31% 60%'));
      expect(p.calls.at(-1)).toEqual(['clear', 'focus', seq]);
    }
    done();
  });

  it('leaves a size the scope does not reach, and one that keeps its own focus, as they are', () => {
    const { state, owner, main, beside, focus, done } = setup('phone');
    showStep('focus', focus('30% 60%', { scope: 'phone' }));
    expect(shows(beside.phone)).toEqual([[at('30% 60%'), MEDIA_QUERIES.phone]]);
    expect(beside.tablet.calls).toEqual([]);
    expect(beside.desktop.calls).toEqual([]);
    endPick('focus');
    // All sizes, edited with the canvas at the size that keeps its own: the others still follow.
    const own = applyOperations(state, [
      { type: 'node.setStyle', owner, nodeId: 'pic', scope: 'phone', property: 'objectPosition', value: '10% 10%' }
    ]).state;
    for (const p of [main, beside.phone]) p.calls.length = 0;
    showStep('focus', focus('30% 60%', {}, own));
    expect(main.calls).toEqual([]);
    expect(beside.phone.calls).toEqual([]);
    expect(shows(beside.tablet)).toEqual([[at('30% 60%'), MEDIA_QUERIES.tablet]]);
    expect(shows(beside.desktop)).toEqual([[at('30% 60%'), MEDIA_QUERIES.desktop]]);
    // Nothing of it is on the canvas, so its handles stay.
    expect(styleStepping.get()).toBe(false);
    done();
  });

  it('hands every page’s step to the save, and leaves a page that has gone alone', async () => {
    const { main, beside, stops, focus, done } = setup();
    savePick(
      'focus',
      () => focus('30% 60%'),
      () => Promise.resolve({ ok: true, revision: 4 })
    );
    stops[2]();
    await new Promise((r) => setTimeout(r));
    for (const p of [main, beside.desktop, beside.tablet, beside.phone])
      expect(p.calls.at(-1)).toEqual(['handoff', 'focus', expect.any(Number), 4]);
    beside.phone.calls.length = 0;
    showStep('focus', focus('40% 40%'));
    expect(beside.phone.calls).toEqual([]);
    done();
  });

  it('shows other styles on the canvas alone', () => {
    const { main, beside, focus, done } = setup();
    showStep('focus', focus(null, { property: 'opacity', value: 0.5 }));
    expect(main.calls).toHaveLength(1);
    for (const p of Object.values(beside)) expect(p.calls).toEqual([]);
    done();
  });

  it('keeps a save’s pick on a page the next pick does not reach, and takes an unsaved step off a page that goes', () => {
    const { main, beside, stops, focus, done } = setup();
    savePick(
      'focus',
      () => focus('30% 60%'),
      () => new Promise(() => {})
    );
    showStep('focus', focus('40% 40%', { scope: 'desktop' }));
    expect(beside.phone.calls.map((c) => c[0])).toEqual(['show']);
    showStep('focus', focus('50% 20%'));
    const seq = beside.tablet.calls.at(-1)![2];
    stops[1]();
    expect(beside.tablet.calls.at(-1)).toEqual(['clear', 'focus', seq]);
    expect(main.calls.at(-1)?.[0]).toBe('show');
    done();
  });
});
