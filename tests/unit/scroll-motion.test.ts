/**
 * Scroll motion (#5051): a page's container rising into place with the scroll. The operation's contract and where it
 * reaches (ordinary containers of a page only), its conflict with an explicit entrance in either order and the
 * entrance's priority in a project edited by hand, the site's stylesheet it writes (nothing while nothing rises), a
 * page served as plain HTML staying plain, and the edit surviving save, reopening, undo and redo, out of the
 * assistant's reach.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElementNode, OwnerRef, ProjectState } from '@shared/types';
import { validateOperation, type EditOperation } from '@shared/ops';
import { DEFAULT_SCROLL_MOTION, isScrollMotion, scrollMotionProblem, withScrollPreset, type ScrollMotion } from '@shared/scroll-motion';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { contentModeRefusal } from '@pipeline/content-mode';
import { resolveEntrance } from '@engine/entrance';
import { pageContentChanged } from '@engine/translation-review';
import { generateProject, pageFile, routeCssFile } from '@generator/index';
import { generateSiteCss } from '@generator/style-rules';
import { EDIT_HOLD_JS, siteRises } from '@generator/scroll-motion';
import { STATIC_PAGE_JS, staticPageIds, staticPageModule } from '@generator/static-pages';
import { toolsForRun } from '@agent/tools';
import { readFields } from '@shared/held';
import { COLLABORATOR_OPERATIONS } from '@shared/live/capabilities';
import { ProjectSession } from '../../src/main/project/session';

const LANDING = 'pg_landing';
const page = (id: string): OwnerRef => ({ kind: 'page', id });
const RISE: ScrollMotion = { preset: 'rise', distance: 32, start: 10, end: 70 };
const SLIDE: ScrollMotion = { preset: 'slide-left', distance: 24, start: 0, end: 80 };
const setMotion = (owner: OwnerRef, nodeId: string, motion: unknown): EditOperation =>
  ({ type: 'node.setScrollMotion', owner, nodeId, motion }) as EditOperation;
const setAppear = (owner: OwnerRef, nodeId: string, value: unknown): EditOperation => ({
  type: 'node.setContent',
  owner,
  nodeId,
  field: 'appear',
  value
});

/** A primitive inserted into `owner` (under `parentId`, else at its top level); the state after, and the new node's id. */
function insert(s: ProjectState, owner: OwnerRef, primitive: string, parentId: string | null = null): { s: ProjectState; id: string } {
  const r = applyOperations(s, [{ type: 'node.insert', owner, parentId, primitive } as EditOperation]);
  return { s: r.state, id: r.results[0].nodeId as string };
}

/**
 * The business starter with a landing page asking for plain HTML: a centred hero, then a plain section with a container
 * inside it, no header.
 */
function landing() {
  let s = createStarterState('business', 'Rise Studio', false);
  s = applyOperations(s, [
    { type: 'page.create', pageId: LANDING, title: 'Landing', route: '/landing/' },
    { type: 'node.insert', owner: page(LANDING), componentId: 'hero.centered', index: 0 } as EditOperation,
    { type: 'page.update', pageId: LANDING, showHeader: false, preferStaticHtml: true }
  ]).state;
  const section = insert(s, page(LANDING), 'container');
  const inner = insert(section.s, page(LANDING), 'container', section.id);
  return { s: inner.s, section: section.id, inner: inner.id };
}

/**
 * A collection loop's repeat put under `parentId` by hand, with `childId` (a new container, unless one is named) as its
 * one item: only where it sits matters here.
 */
function underRepeat(s: ProjectState, parentId: string, childId = 'n_repeated'): { s: ProjectState; repeat: string; child: string } {
  const next = structuredClone(s);
  const tree = next.pages[LANDING];
  const repeat = 'n_loop';
  for (const list of Object.values(tree.nodes).flatMap((n) => ('children' in n && Array.isArray(n.children) ? [n.children] : [])))
    if (list.includes(childId)) list.splice(list.indexOf(childId), 1);
  tree.nodes[repeat] = { id: repeat, kind: 'repeat', list: { $query: { collectionId: 'posts' } }, children: [childId] } as never;
  tree.nodes[childId] ??= { id: childId, kind: 'element', tag: 'div', children: [] } as never;
  (tree.nodes[parentId] as ElementNode).children.push(repeat);
  return { s: next, repeat, child: childId };
}

const nodeOf = (s: ProjectState, id: string) => s.pages[LANDING].nodes[id] as ElementNode;
const refused = (s: ProjectState, ...ops: EditOperation[]) => {
  try {
    applyOperations(s, ops);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('The batch was applied.');
};

describe('the scroll motion contract', () => {
  it('validates the operation: a rise with a bounded whole distance and an ordered entry range, or null', () => {
    const ok = (motion: unknown) => validateOperation(setMotion(page('p'), 'n', motion)).ok;
    expect(ok(RISE)).toBe(true);
    expect(ok(DEFAULT_SCROLL_MOTION)).toBe(true);
    expect(ok(null)).toBe(true);
    expect(ok({ ...RISE, distance: 1 })).toBe(true);
    expect(ok({ ...RISE, distance: 64, start: 0, end: 100 })).toBe(true);
    // Each other preset: a slide travels a distance, a fade and a scale take none.
    for (const preset of ['slide-left', 'slide-right'] as const) expect(ok({ ...RISE, preset })).toBe(true);
    for (const preset of ['fade', 'scale'] as const) expect(ok({ preset, start: 0, end: 100 })).toBe(true);
    for (const bad of [
      { ...RISE, preset: 'fall' },
      { ...RISE, distance: 0 },
      { ...RISE, distance: 65 },
      { ...RISE, distance: 12.5 },
      { ...RISE, distance: '24' },
      { ...RISE, start: -1 },
      { ...RISE, end: 101 },
      { ...RISE, start: 50, end: 50 },
      { ...RISE, start: 80, end: 20 },
      { ...RISE, easing: 'ease' },
      { preset: 'rise', distance: 24, start: 0 },
      { preset: 'rise', start: 0, end: 80 },
      { preset: 'slide-left', start: 0, end: 80 },
      { preset: 'slide-right', distance: 65, start: 0, end: 80 },
      { preset: 'fade', distance: 24, start: 0, end: 80 },
      { preset: 'scale', distance: 1, start: 0, end: 80 },
      { preset: 'fade', start: 60, end: 40 },
      { preset: 'scale', start: 40, end: 40 },
      { preset: 'fade', start: 0.5, end: 40 },
      { preset: 'slide', distance: 24, start: 0, end: 80 },
      undefined,
      'rise'
    ])
      expect(ok(bad), JSON.stringify(bad)).toBe(false);
    // A page or a design (#5379): the shared header and footer and the layouts are refused before they reach the engine.
    expect(validateOperation(setMotion({ kind: 'component', id: 'c' }, 'n', RISE)).ok).toBe(true);
    for (const owner of [
      { kind: 'shell', id: 'header' },
      { kind: 'template', id: 'posts' },
      { kind: 'archive', id: 'posts' }
    ])
      expect(validateOperation(setMotion(owner as OwnerRef, 'n', RISE)).ok).toBe(false);
    // Nothing the operation does not name: no part, item, size or state.
    expect(validateOperation({ ...setMotion(page('p'), 'n', RISE), scope: 'phone' }).ok).toBe(false);
    expect(validateOperation({ ...setMotion(page('p'), 'n', RISE), partId: 'root' }).ok).toBe(false);
  });

  it('checks a stored value the same way', () => {
    expect(isScrollMotion(RISE)).toBe(true);
    expect(scrollMotionProblem({ ...RISE, start: 70, end: 10 })).toMatch(/start must be less than end/);
    expect(scrollMotionProblem({ ...RISE, distance: Number.NaN })).toMatch(/whole number of pixels/);
    expect(scrollMotionProblem({ ...RISE, extra: 1 })).toMatch(/no "extra"/);
    expect(isScrollMotion(null)).toBe(false);
    expect(isScrollMotion({ preset: 'fade', start: 0, end: 50 })).toBe(true);
    expect(scrollMotionProblem({ preset: 'scale', distance: 10, start: 0, end: 50 })).toMatch(/travels no distance/);
    expect(scrollMotionProblem({ preset: 'slide-left', start: 0, end: 50 })).toMatch(/whole number of pixels/);
  });

  it('keeps the range when the preset changes, and the distance between presets that travel', () => {
    expect(withScrollPreset(RISE, 'slide-right')).toEqual({ ...RISE, preset: 'slide-right' });
    expect(withScrollPreset({ ...RISE, preset: 'slide-right' }, 'rise')).toEqual(RISE);
    expect(withScrollPreset(RISE, 'fade')).toEqual({ preset: 'fade', start: 10, end: 70 });
    expect(withScrollPreset({ preset: 'scale', start: 5, end: 50 }, 'slide-left')).toEqual({
      preset: 'slide-left',
      distance: 24,
      start: 5,
      end: 50
    });
  });
});

describe('setting scroll motion', () => {
  it('sets and clears it on a page’s top-level section and on a container inside it', () => {
    const { s, section, inner } = landing();
    let after = applyOperations(s, [setMotion(page(LANDING), section, RISE), setMotion(page(LANDING), inner, DEFAULT_SCROLL_MOTION)]).state;
    expect(nodeOf(after, section).scrollMotion).toEqual(RISE);
    expect(nodeOf(after, inner).scrollMotion).toEqual(DEFAULT_SCROLL_MOTION);
    // The input is never changed: the engine works on its own copy.
    expect(nodeOf(s, section).scrollMotion).toBeUndefined();
    after = applyOperations(after, [setMotion(page(LANDING), section, null)]).state;
    expect(Object.hasOwn(nodeOf(after, section), 'scrollMotion')).toBe(false);
    expect(nodeOf(after, inner).scrollMotion).toEqual(DEFAULT_SCROLL_MOTION);
  });

  it('stores a fade or a scale without a distance, and a slide with one', () => {
    const { s, section, inner } = landing();
    const after = applyOperations(s, [
      setMotion(page(LANDING), section, { preset: 'fade', start: 0, end: 60 }),
      setMotion(page(LANDING), inner, { preset: 'slide-right', distance: 40, start: 0, end: 60 })
    ]).state;
    expect(nodeOf(after, section).scrollMotion).toEqual({ preset: 'fade', start: 0, end: 60 });
    expect(Object.hasOwn(nodeOf(after, section).scrollMotion!, 'distance')).toBe(false);
    expect(nodeOf(after, inner).scrollMotion).toEqual({ preset: 'slide-right', distance: 40, start: 0, end: 60 });
    // Each preset refuses an explicit entrance the same way.
    expect(refused(after, setAppear(page(LANDING), section, 'lift'))).toMatch(/moves with the scroll/);
  });

  it('refuses anything but a container drawn on a page, and a slide anywhere but an ordinary one', () => {
    const { s, section } = landing();
    const heading = insert(s, page(LANDING), 'heading', section);
    expect(refused(heading.s, setMotion(page(LANDING), heading.id, RISE))).toMatch(/Only containers/);
    // A container repeated for each item of a list is drawn as part of the list: it rises, fades or scales, never slides
    // (#5379), since only an ordinary container sits inside the page's clip.
    const repeated = underRepeat(heading.s, section);
    expect(refused(repeated.s, setMotion(page(LANDING), repeated.child, SLIDE))).toMatch(
      /can slide: inside a list, a slot .* use rise, fade, scale/
    );
    // A placement is no container, and content it shows in a slot is drawn as part of it.
    const tree = repeated.s.pages[LANDING];
    const hero = tree.rootIds.find((id) => tree.nodes[id].kind === 'instance')!;
    expect(refused(repeated.s, setMotion(page(LANDING), hero, RISE))).toMatch(/Only containers/);
    const slotted = structuredClone(repeated.s);
    const placed = slotted.pages[LANDING].nodes[hero] as unknown as { slots?: Record<string, string[]> };
    slotted.pages[LANDING].nodes.n_slotted = { id: 'n_slotted', kind: 'element', tag: 'div', children: [] } as never;
    placed.slots = { ...placed.slots, content: [...(placed.slots?.content ?? []), 'n_slotted'] };
    expect(refused(slotted, setMotion(page(LANDING), 'n_slotted', SLIDE))).toMatch(/can slide/);
    // A container the page doesn't draw (left out of every list by a hand edit) takes none.
    const orphan = structuredClone(s);
    orphan.pages[LANDING].nodes.n_orphan = { id: 'n_orphan', kind: 'element', tag: 'div', children: [] } as never;
    expect(refused(orphan, setMotion(page(LANDING), 'n_orphan', RISE))).toMatch(/isn’t drawn anywhere/);
    expect(refused(s, setMotion(page(LANDING), 'n_missing', RISE))).toMatch(/does not exist/);
    expect(refused(s, setMotion(page('pg_missing'), section, RISE))).toMatch(/does not exist/);
    // A value a direct caller passes past the operation's schema is still checked.
    expect(refused(s, setMotion(page(LANDING), section, { ...RISE, end: 5 }))).toMatch(/start must be less than end/);
  });

  it('refuses an explicit entrance and scroll motion together, in either order, all or nothing', () => {
    const { s, section, inner } = landing();
    const rising = applyOperations(s, [setMotion(page(LANDING), section, RISE)]).state;
    expect(refused(rising, setAppear(page(LANDING), section, 'lift'))).toMatch(/moves with the scroll/);
    const entering = applyOperations(s, [setAppear(page(LANDING), section, 'fade')]).state;
    expect(refused(entering, setMotion(page(LANDING), section, RISE))).toMatch(/already has an entrance/);
    // A batch that would end with both is refused whole, the edit before it too.
    expect(
      refused(s, setMotion(page(LANDING), inner, RISE), setMotion(page(LANDING), section, RISE), setAppear(page(LANDING), section, 'lift'))
    ).toMatch(/moves with the scroll/);
    expect(nodeOf(s, inner).scrollMotion).toBeUndefined();
    // Turning a site's entrance off, and clearing either, always works; so does switching, one cleared first.
    const off = nodeOf(applyOperations(rising, [setAppear(page(LANDING), section, 'none')]).state, section);
    expect(off).toMatchObject({ appear: 'none', scrollMotion: RISE });
    const switched = applyOperations(rising, [setMotion(page(LANDING), section, null), setAppear(page(LANDING), section, 'lift')]).state;
    expect(nodeOf(switched, section)).toMatchObject({ appear: 'lift' });
    expect(nodeOf(switched, section).scrollMotion).toBeUndefined();
    expect(
      nodeOf(applyOperations(entering, [setAppear(page(LANDING), section, null), setMotion(page(LANDING), section, RISE)]).state, section)
        .scrollMotion
    ).toEqual(RISE);
    // A slide moved where it can't play (into a list) does nothing, and refuses nothing.
    const listed = underRepeat(rising, section, inner);
    nodeOf(listed.s, inner).scrollMotion = SLIDE;
    expect(nodeOf(applyOperations(listed.s, [setAppear(page(LANDING), inner, 'fade')]).state, inner).appear).toBe('fade');
    // A value edited by hand that does nothing is no rise to refuse an entrance for.
    const broken = structuredClone(s);
    nodeOf(broken, section).scrollMotion = { ...RISE, distance: 500 };
    expect(nodeOf(applyOperations(broken, [setAppear(page(LANDING), section, 'lift')]).state, section).appear).toBe('lift');
  });

  it('is read back as one field, so a rise changed meanwhile is never written over by a typed edit (#5054)', () => {
    const { s, section } = landing();
    const op = setMotion(page(LANDING), section, RISE);
    expect(readFields(s, [op])).toEqual([{ found: true, value: { kind: 'element', value: undefined } }]);
    const rising = applyOperations(s, [op]).state;
    expect(readFields(rising, [op])).toEqual([{ found: true, value: { kind: 'element', value: RISE } }]);
    expect(readFields(s, [setMotion(page(LANDING), 'n_missing', RISE)])?.[0].found).toBe(false);
  });

  it('changes none of a page’s words, so no translation is flagged for review', () => {
    const { s, section } = landing();
    const after = applyOperations(s, [setMotion(page(LANDING), section, RISE)]).state;
    expect(pageContentChanged(s.pages[LANDING], after.pages[LANDING])).toBe(false);
    expect(pageContentChanged(s.pages[LANDING], after.pages[LANDING], { rewritten: true })).toBe(false);
  });

  it('is a design change: Content mode refuses it, collaborators may make it, and the assistant is offered it only for a selected container (#5055)', () => {
    const { s, section } = landing();
    const contentMode = { ...s, manifest: { ...s.manifest, editingMode: 'content' } } as ProjectState;
    expect(contentModeRefusal(contentMode, [setMotion(page(LANDING), section, RISE)])).not.toBeNull();
    expect(COLLABORATOR_OPERATIONS as readonly string[]).toContain('node.setScrollMotion');
    const { tools } = toolsForRun({
      state: s,
      selection: null,
      capabilities: { toolCalling: 'native', contextWindowTokens: 400000 },
      codeEnabled: true,
      definitionOps: true
    });
    expect(JSON.stringify(tools.find((t) => t.name === 'apply_operations')!.parameters)).not.toContain('node.setScrollMotion');
  });
});

describe('the site’s stylesheet', () => {
  it('writes nothing while nothing rises, and one deterministic rule for each container that does', () => {
    const { s, section, inner } = landing();
    const still = generateSiteCss(s);
    expect(still).not.toMatch(/scroll-rise|animation-timeline/);
    const rising = applyOperations(s, [
      setMotion(page(LANDING), inner, DEFAULT_SCROLL_MOTION),
      setMotion(page(LANDING), section, RISE)
    ]).state;
    const css = generateSiteCss(rising);
    expect(css).toContain(
      '@supports (animation-timeline: view()) and (animation-range: entry 0% entry 100%) and (animation-composition: add)'
    );
    expect(css).toContain('@media screen and (prefers-reduced-motion: no-preference)');
    expect(css).toContain('from { translate: 0 var(--so-rise-distance, 0px); }');
    const rule = (id: string) => css.slice(css.indexOf(`.so-n-${id}:not(`), css.indexOf('}', css.indexOf(`.so-n-${id}:not(`)));
    expect(rule(section)).toContain(`.so-n-${section}:not(:focus-within, a:focus-within .so-n-${section}) {`);
    expect(rule(section)).toContain('--so-rise-distance: 32px;');
    expect(rule(section)).toContain('animation-range: entry 10% entry 70%;');
    expect(rule(section)).toContain('animation-composition: add;');
    expect(rule(section)).toContain('animation-timeline: view();');
    expect(rule(section)).not.toMatch(/opacity|transform:/);
    expect(rule(inner)).toContain('animation-range: entry 0% entry 80%;');
    expect(rule(inner)).toContain('--so-rise-distance: 24px;');
    // Only this block is added: the rest of the stylesheet is what it was.
    expect(css.replace(/\n\/\* Scroll motion:[\s\S]*?\n}\n/, '')).toBe(still);
    // The website's stylesheet never names the editor; its preview holds still in Edit.
    expect(css).not.toContain('data-so-editing');
    expect(generateSiteCss(rising, true)).toContain(`html:not([data-so-editing]) .so-n-${section}:not(`);
    // The same project writes the same rules, whatever order its edits came in.
    const other = applyOperations(s, [
      setMotion(page(LANDING), section, RISE),
      setMotion(page(LANDING), inner, DEFAULT_SCROLL_MOTION)
    ]).state;
    expect(generateSiteCss(other)).toBe(css);
  });

  it('writes the keyframes of the presets in use only, a slide mirrored right to left and held inside the page’s width', () => {
    const { s, section, inner } = landing();
    const fading = applyOperations(s, [
      setMotion(page(LANDING), section, { preset: 'fade', start: 0, end: 50 }),
      setMotion(page(LANDING), inner, { preset: 'scale', start: 20, end: 90 })
    ]).state;
    const css = generateSiteCss(fading);
    expect(css).toContain('@keyframes so-scroll-fade {\n\t\t\tfrom { opacity: 0; }\n\t\t}');
    expect(css).toContain('from { scale: 0.92; }');
    expect(css).not.toMatch(/so-scroll-rise|so-scroll-slide|overflow-x|:dir\(/);
    const rule = (c: string, id: string) => c.slice(c.indexOf(`.so-n-${id}:not(`), c.indexOf('}', c.indexOf(`.so-n-${id}:not(`)));
    // A fade ends on the container's own opacity, a scale adds to its own size.
    expect(rule(css, section)).toContain('animation-name: so-scroll-fade;');
    expect(rule(css, section)).toContain('animation-composition: replace;');
    expect(rule(css, inner)).toContain('animation-name: so-scroll-scale;');
    expect(rule(css, inner)).toContain('animation-composition: add;');
    expect(rule(css, inner)).toContain('animation-range: entry 20% entry 90%;');

    const sliding = applyOperations(s, [
      setMotion(page(LANDING), section, { preset: 'slide-left', distance: 40, start: 0, end: 50 }),
      setMotion(page(LANDING), inner, { preset: 'slide-right', distance: 16, start: 0, end: 50 })
    ]).state;
    const slid = generateSiteCss(sliding);
    expect(slid).toContain('@supports (overflow-x: clip) and selector(main:has(*)) and selector(:dir(rtl))');
    const held = [section, inner].sort().map((id) => `.so-n-${id}`);
    expect(slid).toContain(`main:has(${held.join(', ')}) {\n\t\t\t\toverflow-x: clip;`);
    expect(slid.match(/@keyframes so-scroll-slide/g)).toHaveLength(1);
    expect(slid).toContain('from { translate: var(--so-slide-shift, 0px) 0; }');
    expect(slid).toContain(`.so-n-${section} {\n\t\t\t\t--so-slide-shift: 40px;`);
    expect(slid).toContain(`.so-n-${section}:dir(rtl) {\n\t\t\t\t--so-slide-shift: -40px;`);
    expect(slid).toContain(`.so-n-${inner} {\n\t\t\t\t--so-slide-shift: -16px;`);
    expect(slid).toContain(`.so-n-${inner}:dir(rtl) {\n\t\t\t\t--so-slide-shift: 16px;`);
    expect(rule(slid, section)).toContain('animation-name: so-scroll-slide;');
    expect(rule(slid, section)).toContain('animation-composition: add;');
    expect(rule(slid, inner)).toContain('animation-name: so-scroll-slide;');
    expect(rule(slid, inner)).toContain('animation-composition: add;');
    // Still nothing more than the one block.
    expect(slid.replace(/\n\/\* Scroll motion:[\s\S]*?\n}\n/, '')).toBe(generateSiteCss(s));
  });

  it('holds still a slide that could escape the page’s clip: on a container placed absolutely or fixed, or inside one', () => {
    const { s, section, inner } = landing();
    const slide = { preset: 'slide-left', distance: 24, start: 0, end: 80 };
    const sliding = applyOperations(s, [setMotion(page(LANDING), inner, slide)]).state;
    expect(siteRises(sliding).map((r) => r.nodeId)).toEqual([inner]);
    for (const [where, styles] of [
      ['the container, at one size', { tablet: { position: 'absolute' } }],
      ['the container, in a state', { 'base:hover': { position: 'fixed' } }]
    ] as const) {
      const placed = structuredClone(sliding);
      nodeOf(placed, inner).styles = styles as never;
      expect(siteRises(placed), where).toEqual([]);
      expect(generateSiteCss(placed), where).not.toContain('so-scroll-slide');
    }
    // A container it sits in, placed out of flow, carries it outside the clip too.
    const around = structuredClone(sliding);
    nodeOf(around, section).styles = { base: { position: 'absolute' } } as never;
    expect(siteRises(around)).toEqual([]);
    // Sticky and relative stay in the page's flow; and a fade or a rise of a placed container still plays.
    const sticky = structuredClone(sliding);
    nodeOf(sticky, section).styles = { base: { position: 'sticky' } } as never;
    expect(siteRises(sticky).map((r) => r.nodeId)).toEqual([inner]);
    const fading = structuredClone(around);
    nodeOf(fading, inner).scrollMotion = { preset: 'fade', start: 0, end: 80 };
    expect(siteRises(fading).map((r) => r.nodeId)).toEqual([inner]);
    // Reset defaults are not what the page draws: a position kept only there holds nothing still.
    const reset = structuredClone(sliding);
    Object.assign(nodeOf(reset, section), { startStyles: { base: { position: 'absolute' } } });
    expect(siteRises(reset).map((r) => r.nodeId)).toEqual([inner]);
    // A tree edited by hand into a cycle (a container listed as a child of its own child) ends the walk.
    const cycle = structuredClone(sliding);
    nodeOf(cycle, inner).children.push(section);
    expect(siteRises(cycle).map((r) => r.nodeId)).toEqual([inner]);
  });

  it('plays the entrance of a container edited by hand to have both, and nothing of a value it cannot read or reach', () => {
    const { s, section, inner } = landing();
    const hand = structuredClone(s);
    Object.assign(nodeOf(hand, section), { appear: 'lift', scrollMotion: RISE });
    Object.assign(nodeOf(hand, inner), { scrollMotion: { ...RISE, distance: 500 } });
    expect(siteRises(hand)).toEqual([]);
    expect(generateSiteCss(hand)).not.toContain('scroll-rise');
    expect(resolveEntrance(hand, page(LANDING), section)).toEqual({ preset: 'lift', source: 'node' });
    const markup = generateProject(hand).get(pageFile(hand.pages[LANDING]))!;
    expect(markup.match(new RegExp(`<[a-z]+ [^>]*so-n-${section}[^>]*>`))?.[0]).toContain('data-appear="lift"');
    // A slide moved where it can't play (into a list) keeps the value, which does nothing there; a rise moved there
    // plays on (#5379).
    const sliding = applyOperations(s, [setMotion(page(LANDING), inner, SLIDE)]).state;
    expect(siteRises(sliding)).toEqual([{ nodeId: inner, motion: SLIDE }]);
    const moved = underRepeat(sliding, section, inner).s;
    expect(nodeOf(moved, inner).scrollMotion).toEqual(SLIDE);
    expect(siteRises(moved)).toEqual([]);
    nodeOf(moved, inner).scrollMotion = RISE;
    expect(siteRises(moved)).toEqual([{ nodeId: inner, motion: RISE }]);
  });

  it('starts the editor’s own frames in Edit before the page is drawn, while something rises, and never the website', () => {
    const { s, section } = landing();
    const layout = (state: ProjectState, instrument: boolean) => generateProject(state, { instrument }).get('src/routes/+layout.svelte')!;
    expect(EDIT_HOLD_JS).toBe('if (/^so-/.test(window.name)) document.documentElement.setAttribute("data-so-editing", "");');
    expect(layout(s, true)).not.toContain(EDIT_HOLD_JS);
    const rising = applyOperations(s, [setMotion(page(LANDING), section, RISE)]).state;
    expect(layout(rising, true)).toContain(`<script>${EDIT_HOLD_JS}</script>`);
    expect(layout(rising, false)).not.toContain('data-so-editing');
    expect(layout(rising, false)).toBe(layout(s, false));
  });

  it('takes the place of the entrance the site’s motion style gives a top-level section', () => {
    const { s, section } = landing();
    const lift = applyOperations(s, [{ type: 'token.setMotion', motion: { entrance: 'lift', speed: 'standard' } }]).state;
    expect(resolveEntrance(lift, page(LANDING), section)).toEqual({ preset: 'lift', source: 'site' });
    const rising = applyOperations(lift, [setMotion(page(LANDING), section, RISE)]).state;
    expect(resolveEntrance(rising, page(LANDING), section)).toEqual({ preset: undefined, source: undefined });
    expect(siteRises(rising)).toEqual([{ nodeId: section, motion: RISE }]);
    // Cleared, it follows the site again.
    const cleared = applyOperations(rising, [setMotion(page(LANDING), section, null)]).state;
    expect(resolveEntrance(cleared, page(LANDING), section)).toEqual({ preset: 'lift', source: 'site' });
  });
});

describe('a page served as plain HTML', () => {
  it('stays plain with a rising container: no script and no markup more, only the stylesheet’s rules', () => {
    const { s, section, inner } = landing();
    expect(staticPageIds(s)).toContain(LANDING);
    const rising = applyOperations(s, [
      setMotion(page(LANDING), section, RISE),
      setMotion(page(LANDING), inner, DEFAULT_SCROLL_MOTION)
    ]).state;
    expect(staticPageIds(rising)).toContain(LANDING);
    const before = generateProject(s);
    const after = generateProject(rising);
    expect(after.get(staticPageModule(rising.pages[LANDING]))).toBe(STATIC_PAGE_JS);
    // The rules are the page's own, in the stylesheet of its route's that its module already imports (#5314).
    const sheet = routeCssFile({ kind: 'page', id: LANDING });
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter((p) => after.get(p) !== before.get(p));
    expect(changed).toEqual([sheet]);
    expect(after.get(changed[0])).toContain(`.so-n-${section}:not(`);
    expect(after.get(pageFile(rising.pages[LANDING]))).toContain(`\timport "../../lib/siteorigin/styles/route-page-${LANDING}.css";`);
  });
});

describe('in the project session', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('saves, reopens, undoes and redoes it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-rise-'));
    dirs.push(dir);
    const { s: start, section } = landing();
    const s = await ProjectSession.create(dir, start);
    const onDisk = () =>
      (JSON.parse(readFileSync(join(dir, `siteorigin/pages/${LANDING}.json`), 'utf8')) as { nodes: Record<string, ElementNode> }).nodes[
        section
      ].scrollMotion;
    expect((await s.apply({ operations: [setMotion(page(LANDING), section, RISE)] }, { label: 'Rise' })).ok).toBe(true);
    expect(onDisk()).toEqual(RISE);
    expect(s.historyInfo().undoLabel).toBe('Rise');
    await s.close();

    const reopened = await ProjectSession.open(dir, 'test');
    expect((reopened.state.pages[LANDING].nodes[section] as ElementNode).scrollMotion).toEqual(RISE);
    expect((await reopened.apply({ operations: [setMotion(page(LANDING), section, null)] }, { label: 'Still' })).ok).toBe(true);
    expect(onDisk()).toBeUndefined();
    expect((await reopened.undo()).ok).toBe(true);
    expect(onDisk()).toEqual(RISE);
    expect((reopened.state.pages[LANDING].nodes[section] as ElementNode).scrollMotion).toEqual(RISE);
    expect((await reopened.redo()).ok).toBe(true);
    expect(onDisk()).toBeUndefined();
    await reopened.close();
  });
});
