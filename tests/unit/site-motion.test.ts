/**
 * The site's motion style and the entrance resolver (#3490): the operation that sets and clears the style, validated
 * and undone in one step, and the one answer to which entrance a section or container gets and where it comes from: its
 * own choice, then its design's, then the site's, which reaches only a page's own top-level sections. `none` at each
 * level, the shared header and footer, and the edits that move a turned-off entrance around.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ComponentDefinition, ElementNode, InstanceNode, OwnerRef, ProjectState, SiteMotion } from '@shared/types';
import { validateOperation, type EditOperation } from '@shared/ops';
import { siteMotion } from '@shared/motion';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { inheritedEntrance, resolveEntrance } from '@engine/entrance';
import { generateProject } from '@generator/index';
import { executeTool, toolsForRun, type ToolHost } from '@agent/tools';
import { ProjectSession } from '../../src/main/project/session';
import { projectDesign } from './fixtures/packs';
import { BANNER, HERO } from './fixtures/appear-designs';

const home = (s: ProjectState) => s.pages[s.site.homePageId];
const page = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });
const footer: OwnerRef = { kind: 'shell', id: 'footer' };
const header: OwnerRef = { kind: 'shell', id: 'header' };
const apply = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const motion = (value: SiteMotion | null): EditOperation => ({ type: 'token.setMotion', motion: value });
const appear = (owner: OwnerRef, nodeId: string, value: unknown): EditOperation => ({ type: 'node.setContent', owner, nodeId, field: 'appear', value });
const lift = (s: ProjectState) => apply(s, motion({ entrance: 'lift', speed: 'standard' }));
const NOTHING = { preset: undefined, source: undefined };

/** A placement of `def` added to the top level of `owner`, at the end; returns it. */
function place(s: ProjectState, owner: OwnerRef, def: { id: string }): { s: ProjectState; id: string } {
  const r = applyOperations(s, [{ type: 'node.insert', owner, parentId: null, definitionId: def.id }]);
  return { s: r.state, id: r.results[0].nodeId as string };
}

/** The business starter with a managed Hero of the project's own placed at the end of Home: a section built in the editor. */
function withHero() {
  const s = createStarterState('business', 'Motion Studio', false);
  const def = projectDesign(s, HERO);
  const placed = place(s, page(s), def);
  return { s: placed.s, hero: placed.id, def, design: { kind: 'component', id: def.id } as OwnerRef };
}

/** One of the starter's own sections on Home: Foundation's code, which places data-appear={so_appear}. */
const codeSection = (s: ProjectState, componentId = 'hero.split') =>
  home(s).rootIds.find((id) => {
    const n = home(s).nodes[id];
    return n.kind === 'instance' && s.components[n.definitionId]?.componentId === componentId;
  })!;

describe('the site’s motion style', () => {
  it('validates the operation: an entrance and a speed it knows, or null', () => {
    expect(validateOperation({ type: 'token.setMotion', motion: { entrance: 'lift', speed: 'brisk' } }).ok).toBe(true);
    expect(validateOperation({ type: 'token.setMotion', motion: { entrance: 'none', speed: 'leisurely' } }).ok).toBe(true);
    expect(validateOperation({ type: 'token.setMotion', motion: null }).ok).toBe(true);
    for (const bad of [{}, { motion: 'lift' }, { motion: { entrance: 'zoom', speed: 'standard' } }, { motion: { entrance: 'fade', speed: 'slow' } }, { motion: { entrance: 'fade' } }, { motion: { entrance: 'fade', speed: 'brisk', delay: 2 } }])
      expect(validateOperation({ type: 'token.setMotion', ...bad }).ok, JSON.stringify(bad)).toBe(false);
    // The engine checks for itself what reaches it without the session's validation.
    const s = createStarterState('business', 'Motion Studio', false);
    const raw = (m: unknown) => () => applyOperations(s, [{ type: 'token.setMotion', motion: m } as EditOperation]);
    expect(raw({ entrance: 'zoom', speed: 'standard' })).toThrow(/entrance is none, fade, lift, scale-subtle/);
    expect(raw({ entrance: 'fade', speed: 'slow' })).toThrow(/motion speed is brisk, standard, leisurely/);
    expect(raw({ entrance: 'fade', speed: 'brisk', delay: 2 })).toThrow(/an entrance and a speed only, not delay/);
    expect(raw(undefined)).toThrow(/an entrance and a speed, or null to remove it/);
    expect(raw('lift')).toThrow(/an entrance and a speed, or null to remove it/);
    expect(raw(['lift', 'brisk'])).toThrow(/an entrance and a speed, or null to remove it/);
  });

  it('sets, replaces and removes the style in the tokens document, and a site without one has none', () => {
    let s = apply(createStarterState('business', 'Motion Studio', false), { type: 'token.set', tokenId: 'color.brand', value: '#336699' }, { type: 'token.setColorScheme', mode: 'system' });
    const rest = structuredClone(s.tokens);
    expect(Object.hasOwn(s.tokens, 'motion')).toBe(false);
    expect(siteMotion(s.tokens)).toBeUndefined();
    s = apply(s, motion({ entrance: 'lift', speed: 'brisk' }));
    expect(s.tokens).toEqual({ ...rest, motion: { entrance: 'lift', speed: 'brisk' } });
    s = apply(s, motion({ entrance: 'none', speed: 'leisurely' }));
    expect(siteMotion(s.tokens)).toEqual({ entrance: 'none', speed: 'leisurely' });
    s = apply(s, motion(null));
    expect(s.tokens).toEqual(rest);
    // Removing one the site doesn't have is no change.
    expect(apply(s, motion(null)).tokens).toEqual(s.tokens);
  });

  it('reads a hand-edited style only when the editor knows it, as no style otherwise', () => {
    for (const bad of [{ entrance: 'zoom', speed: 'standard' }, { entrance: 'lift' }, { speed: 'brisk' }, { entrance: 'lift', speed: 'slow' }, [], 'lift', null])
      expect(siteMotion({ motion: bad as unknown as SiteMotion }), JSON.stringify(bad)).toBeUndefined();
    expect(siteMotion({ motion: { entrance: 'scale-subtle', speed: 'brisk', extra: 1 } as unknown as SiteMotion })).toEqual({ entrance: 'scale-subtle', speed: 'brisk' });
    const { s, hero } = withHero();
    s.tokens.motion = { entrance: 'zoom', speed: 'standard' } as unknown as SiteMotion;
    expect(resolveEntrance(s, page(s), hero)).toEqual(NOTHING);
    // What a section chooses for itself still shows.
    expect(resolveEntrance(apply(s, appear(page(s), hero, 'fade')), page(s), hero)).toEqual({ preset: 'fade', source: 'node' });
  });

  describe('in the project session', () => {
    const dirs: string[] = [];
    afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

    it('sets and removes the style in one undo step each, written to the tokens document', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'so-motion-'));
      dirs.push(dir);
      const s = await ProjectSession.create(dir, createStarterState('business', 'Motion Studio', false));
      const onDisk = () => JSON.parse(readFileSync(join(dir, 'siteorigin/tokens.json'), 'utf8')) as { motion?: unknown };
      const entries = () => s.historyInfo().entries.length;
      const start = entries();
      expect((await s.apply({ operations: [motion({ entrance: 'fade', speed: 'brisk' })] }, { label: 'Site motion' })).ok).toBe(true);
      expect(onDisk().motion).toEqual({ entrance: 'fade', speed: 'brisk' });
      expect(entries()).toBe(start + 1);
      expect(s.historyInfo().undoLabel).toBe('Site motion');
      expect(s.historyInfo().entries.at(-1)?.label).toBe('Site motion');
      // The same style again changes nothing and records nothing.
      expect((await s.apply({ operations: [motion({ entrance: 'fade', speed: 'brisk' })] }, { label: 'Again' })).ok).toBe(true);
      expect(entries()).toBe(start + 1);
      // A batch the engine refuses leaves the style and History as they were.
      expect((await s.apply({ operations: [motion({ entrance: 'lift', speed: 'standard' }), { type: 'node.remove', owner: { kind: 'page', id: s.state.site.homePageId }, nodeId: 'n_missing' }] }, { label: 'Refused' })).ok).toBe(false);
      expect(s.state.tokens.motion).toEqual({ entrance: 'fade', speed: 'brisk' });
      expect(entries()).toBe(start + 1);
      // So does one the session's validation refuses.
      expect((await s.apply({ operations: [{ type: 'token.setMotion', motion: { entrance: 'zoom', speed: 'brisk' } } as unknown as EditOperation] }, { label: 'Invalid' })).ok).toBe(false);
      expect(entries()).toBe(start + 1);
      expect((await s.apply({ operations: [motion(null)] }, { label: 'No site motion' })).ok).toBe(true);
      expect(Object.hasOwn(onDisk(), 'motion')).toBe(false);
      expect(entries()).toBe(start + 2);
      expect((await s.undo()).ok).toBe(true);
      expect(s.state.tokens.motion).toEqual({ entrance: 'fade', speed: 'brisk' });
      expect(onDisk().motion).toEqual({ entrance: 'fade', speed: 'brisk' });
      expect((await s.undo()).ok).toBe(true);
      expect(Object.hasOwn(s.state.tokens, 'motion')).toBe(false);
      expect(Object.hasOwn(onDisk(), 'motion')).toBe(false);
      expect((await s.redo()).ok).toBe(true);
      expect(onDisk().motion).toEqual({ entrance: 'fade', speed: 'brisk' });
    });
  });

  it('records nothing for the style the site has already, stored in any key order', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-motion-'));
    try {
      const start = createStarterState('business', 'Motion Studio', false);
      start.tokens.motion = { speed: 'brisk', entrance: 'fade' } as SiteMotion;
      const s = await ProjectSession.create(dir, start);
      const file = join(dir, 'siteorigin/tokens.json');
      const before = readFileSync(file, 'utf8');
      const entries = s.historyInfo().entries.length;
      expect((await s.apply({ operations: [motion({ entrance: 'fade', speed: 'brisk' })] }, { label: 'Same' })).ok).toBe(true);
      expect(s.historyInfo().entries.length).toBe(entries);
      expect(readFileSync(file, 'utf8')).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('changes nothing the site generates while only the style is set', () => {
    // With an entrance of the section's own on the page, so a speed would have something to change.
    const { s: start, hero } = withHero();
    const s = apply(start, appear(page(start), hero, 'fade'));
    const before = generateProject(s);
    expect([...before.values()].some((text) => text.includes('data-appear'))).toBe(true);
    for (const speed of ['brisk', 'standard', 'leisurely'] as const) {
      const after = generateProject(apply(s, motion({ entrance: 'lift', speed })));
      expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
      for (const [path, text] of before) expect(after.get(path), `${speed}: ${path}`).toBe(text);
    }
  });

  it('reaches the assistant through update_site_brand, never a raw operation (#3499)', async () => {
    const s = createStarterState('business', 'Motion Studio', false);
    const { tools } = toolsForRun({ state: s, selection: null, capabilities: { toolCalling: 'native', contextWindowTokens: 400000 }, codeEnabled: true, definitionOps: true });
    const offered = JSON.stringify(tools.find((t) => t.name === 'apply_operations')!.parameters);
    expect(offered).toContain('token.setColorScheme');
    expect(offered).not.toContain('token.setMotion');
    expect(Object.keys((tools.find((t) => t.name === 'update_site_brand')!.parameters as { properties: object }).properties)).toEqual(expect.arrayContaining(['motionEntrance', 'motionSpeed']));
    let applied = 0;
    const host = { state: () => s, revision: () => 7, apply: async () => (applied++, { ok: true }) } as unknown as ToolHost;
    // Anywhere in the batch, after an operation it may send.
    const operations = [{ type: 'site.update', tagline: 'Calm rooms' }, motion({ entrance: 'lift', speed: 'standard' })];
    const sent = (await executeTool('apply_operations', JSON.stringify({ expectedRevision: 7, operations }), host, 'c1')).content as { error?: { message: string } };
    expect(sent.error?.message).toMatch(/token\.setMotion is not available here\. Set the site's motion style with update_site_brand/);
    expect(applied).toBe(0);
  });
});

describe('the entrance a section or container gets', () => {
  it('takes the placement’s choice, then its design’s, then the site’s, for a section built in the editor', () => {
    const { s: start, hero, design, def } = withHero();
    const root = def.tree!.rootIds[0];
    let s = lift(start);
    expect(resolveEntrance(s, page(s), hero)).toEqual({ preset: 'lift', source: 'site' });
    s = apply(s, appear(design, root, 'fade'));
    expect(resolveEntrance(s, page(s), hero)).toEqual({ preset: 'fade', source: 'design' });
    s = apply(s, appear(page(s), hero, 'scale-subtle'));
    expect(resolveEntrance(s, page(s), hero)).toEqual({ preset: 'scale-subtle', source: 'node' });
    s = apply(s, appear(page(s), hero, 'none'));
    expect(resolveEntrance(s, page(s), hero)).toEqual({ preset: undefined, source: 'off' });
    s = apply(s, appear(page(s), hero, null));
    expect(resolveEntrance(s, page(s), hero)).toEqual({ preset: 'fade', source: 'design' });
    // A value the editor doesn't know (a hand edit) is no choice.
    const unknown = structuredClone(s);
    (home(unknown).nodes[hero] as InstanceNode).appear = 'spin' as never;
    expect(resolveEntrance(unknown, page(s), hero)).toEqual({ preset: 'fade', source: 'design' });
    // The design's `none` is its choice: the site's style passes the section by, though the section may still choose.
    s = apply(s, appear(design, root, 'none'));
    expect(resolveEntrance(s, page(s), hero)).toEqual({ preset: undefined, source: 'design' });
    expect(resolveEntrance(apply(s, appear(page(s), hero, 'lift')), page(s), hero)).toEqual({ preset: 'lift', source: 'node' });
    s = apply(s, appear(design, root, null));
    expect(resolveEntrance(s, page(s), hero)).toEqual({ preset: 'lift', source: 'site' });
    // The site's own `none`, and no style at all.
    s = apply(s, motion({ entrance: 'none', speed: 'brisk' }));
    expect(resolveEntrance(s, page(s), hero)).toEqual({ preset: undefined, source: 'site' });
    s = apply(s, motion(null));
    expect(resolveEntrance(s, page(s), hero)).toEqual(NOTHING);
    // The design's node answers for the design: its own choice, never the site's.
    expect(resolveEntrance(lift(s), design, root)).toEqual(NOTHING);
    expect(resolveEntrance(apply(lift(s), appear(design, root, 'fade')), design, root)).toEqual({ preset: 'fade', source: 'node' });
    expect(resolveEntrance(apply(lift(s), appear(design, root, 'none')), design, root)).toEqual({ preset: undefined, source: 'off' });
  });

  it('says what following would give, whatever the node has chosen (#3498)', () => {
    const { s: start, hero, def, design } = withHero();
    let s = lift(start);
    const follow = (st: ProjectState) => inheritedEntrance(st, page(st), hero);
    for (const chosen of ['fade', 'none']) expect(follow(apply(s, appear(page(s), hero, chosen)))).toEqual({ preset: 'lift', source: 'site' });
    const still = apply(s, motion({ entrance: 'none', speed: 'standard' }), appear(page(s), hero, 'fade'));
    expect(follow(still)).toEqual({ preset: undefined, source: 'site' });
    expect(follow(apply(s, appear(design, def.tree!.rootIds[0], 'none'), appear(page(s), hero, 'fade')))).toEqual({ preset: undefined, source: 'design' });
    s = apply(s, appear(design, def.tree!.rootIds[0], 'scale-subtle'), appear(page(s), hero, 'fade'));
    expect(resolveEntrance(s, page(s), hero)).toEqual({ preset: 'fade', source: 'node' });
    expect(follow(s)).toEqual({ preset: 'scale-subtle', source: 'design' });
    expect(inheritedEntrance(s, page(s), 'gone')).toEqual(NOTHING);
  });

  it('follows a design whose root places another design, `none` included', () => {
    const { s: start, def: hero } = withHero();
    let s = lift(start);
    // An outer design whose root is a placement of the Hero.
    const outer: ComponentDefinition = { ...structuredClone(hero), id: 'proj.outer-aa1aa', componentId: 'project.outer', name: 'Outer', properties: {}, parts: { root: { nodeId: 'wrap', label: 'Root' } }, tree: { rootIds: ['wrap'], nodes: { wrap: { id: 'wrap', kind: 'instance', definitionId: hero.id, props: {} } } } };
    s.components[outer.id] = outer;
    const placed = place(s, page(s), outer);
    s = placed.s;
    const at = (st: ProjectState) => resolveEntrance(st, page(st), placed.id);
    const wrap = (st: ProjectState, v: unknown) => apply(st, appear({ kind: 'component', id: outer.id }, 'wrap', v));
    expect(at(s)).toEqual({ preset: 'lift', source: 'site' });
    s = apply(s, appear({ kind: 'component', id: hero.id }, hero.tree!.rootIds[0], 'fade'));
    expect(at(s)).toEqual({ preset: 'fade', source: 'design' });
    expect(at(wrap(s, 'scale-subtle'))).toEqual({ preset: 'scale-subtle', source: 'design' });
    expect(at(wrap(s, 'none'))).toEqual({ preset: undefined, source: 'design' });
    expect(at(apply(wrap(s, 'none'), appear(page(s), placed.id, 'fade')))).toEqual({ preset: 'fade', source: 'node' });
    // The inner design's own `none`, with the wrapper choosing nothing, is the outer design's too.
    expect(at(apply(s, appear({ kind: 'component', id: hero.id }, hero.tree!.rootIds[0], 'none')))).toEqual({ preset: undefined, source: 'design' });
  });

  it('gives code that takes its placement’s entrance a choice from each level, and code that can’t take one none', () => {
    let s = createStarterState('business', 'Motion Studio', false);
    const hero = codeSection(s);
    expect(s.components[(home(s).nodes[hero] as InstanceNode).definitionId].kind).toBe('code');
    expect(resolveEntrance(s, page(s), hero)).toEqual(NOTHING);
    s = lift(s);
    expect(resolveEntrance(s, page(s), hero)).toEqual({ preset: 'lift', source: 'site' });
    s = apply(s, appear(page(s), hero, 'fade'));
    expect(resolveEntrance(s, page(s), hero)).toEqual({ preset: 'fade', source: 'node' });
    s = apply(s, appear(page(s), hero, 'none'));
    expect(resolveEntrance(s, page(s), hero)).toEqual({ preset: undefined, source: 'off' });
    // Code that gives so_appear a value of its own, or places none, takes nothing, a choice left on its placement included.
    const def = s.components[(home(s).nodes[hero] as InstanceNode).definitionId];
    for (const source of ['<script>let { so_appear = \'fade\' } = $props();</script>\n<section data-appear={so_appear}>Hi</section>', '<section>Hi</section>']) {
      const t = structuredClone(s);
      t.components[def.id] = { ...def, source };
      delete (home(t).nodes[hero] as InstanceNode).appear;
      expect(resolveEntrance(t, page(t), hero), source).toEqual(NOTHING);
      (home(t).nodes[hero] as InstanceNode).appear = 'lift';
      expect(resolveEntrance(t, page(t), hero), source).toEqual(NOTHING);
    }
  });

  it('turns `none` into no entrance at each level', () => {
    const { s: start, hero, design, def } = withHero();
    const root = def.tree!.rootIds[0];
    const s = apply(start, motion({ entrance: 'fade', speed: 'standard' }), appear(design, root, 'lift'));
    // The placement turns off its design's, and the design the site's.
    expect(resolveEntrance(apply(s, appear(page(s), hero, 'none')), page(s), hero)).toEqual({ preset: undefined, source: 'off' });
    expect(resolveEntrance(apply(s, appear(design, root, 'none')), page(s), hero)).toEqual({ preset: undefined, source: 'design' });
    expect(resolveEntrance(apply(s, appear(design, root, null), motion({ entrance: 'none', speed: 'standard' })), page(s), hero)).toEqual({ preset: undefined, source: 'site' });
    // A top-level container turns off the site's.
    const r = applyOperations(s, [{ type: 'node.insert', owner: page(s), parentId: null, primitive: 'container' }]);
    const box = r.results[0].nodeId as string;
    expect(resolveEntrance(r.state, page(s), box)).toEqual({ preset: 'fade', source: 'site' });
    expect(resolveEntrance(apply(r.state, motion({ entrance: 'none', speed: 'brisk' })), page(s), box)).toEqual({ preset: undefined, source: 'site' });
    const off = apply(r.state, appear(page(s), box, 'none'));
    expect((home(off).nodes[box] as ElementNode).appear).toBe('none');
    expect(resolveEntrance(off, page(s), box)).toEqual({ preset: undefined, source: 'off' });
  });

  it('reaches only a page’s own top-level sections: never the shared header or footer, or anything nested', () => {
    const { s: start, def } = withHero();
    let s = lift(start);
    // The starter's header and footer, whose code takes no entrance of the editor's.
    for (const part of [header, footer]) for (const id of s.site.shell[part.id as 'header' | 'footer'].rootIds) expect(resolveEntrance(s, part, id)).toEqual(NOTHING);
    // A section that could take one, in the footer and the header: only what it chooses itself.
    for (const part of [header, footer]) {
      const placed = place(s, part, def);
      expect(resolveEntrance(placed.s, part, placed.id)).toEqual(NOTHING);
      expect(resolveEntrance(apply(placed.s, appear(part, placed.id, 'fade')), part, placed.id)).toEqual({ preset: 'fade', source: 'node' });
    }
    // A container inside a section's slot, and a container inside a design.
    const sec = applyOperations(s, [{ type: 'node.insert', owner: page(s), parentId: null, componentId: 'layout.section' }]);
    s = sec.state;
    const sectionId = sec.results[0].nodeId as string;
    expect(resolveEntrance(s, page(s), sectionId)).toEqual({ preset: 'lift', source: 'site' });
    const nested = applyOperations(s, [{ type: 'node.insert', owner: page(s), parentId: sectionId, slot: 'content', primitive: 'stack' }]);
    s = nested.state;
    const stack = nested.results[0].nodeId as string;
    expect(resolveEntrance(s, page(s), stack)).toEqual(NOTHING);
    expect(resolveEntrance(apply(s, appear(page(s), stack, 'scale-subtle')), page(s), stack)).toEqual({ preset: 'scale-subtle', source: 'node' });
    const banner = projectDesign(s, BANNER);
    expect(resolveEntrance(s, { kind: 'component', id: banner.id }, 'panel')).toEqual(NOTHING);
    // A top-level container inside another: nested, so none; a card a component inserts as an element, and a menu.
    const box = applyOperations(s, [{ type: 'node.insert', owner: page(s), parentId: null, primitive: 'container' }]);
    s = box.state;
    const boxId = box.results[0].nodeId as string;
    const inner = applyOperations(s, [{ type: 'node.insert', owner: page(s), parentId: boxId, primitive: 'container' }]);
    expect(resolveEntrance(inner.state, page(s), inner.results[0].nodeId as string)).toEqual(NOTHING);
    const nav = structuredClone(s);
    (home(nav).nodes[boxId] as ElementNode).tag = 'nav';
    expect(resolveEntrance(nav, page(nav), boxId)).toEqual(NOTHING);
    const hero = home(s).rootIds.find((id) => home(s).nodes[id].kind === 'instance' && (home(s).nodes[id] as InstanceNode).definitionId === def.id)!;
    const card = structuredClone(s);
    card.components[def.id] = { ...card.components[def.id], insertAs: 'element' };
    expect(resolveEntrance(card, page(card), hero)).toEqual(NOTHING);
    const menu = structuredClone(s);
    (menu.components[def.id].tree!.nodes[def.tree!.rootIds[0]] as ElementNode).tag = 'nav';
    expect(resolveEntrance(menu, page(menu), hero)).toEqual(NOTHING);
    // A draft page's sections take it, as they will once published.
    const about = s.site.pageOrder.find((id) => id !== s.site.homePageId)!;
    const draft = place(apply(s, { type: 'page.update', pageId: about, draft: true }), { kind: 'page', id: about }, def);
    expect(draft.s.pages[about].draft).toBe(true);
    expect(resolveEntrance(draft.s, { kind: 'page', id: about }, draft.id)).toEqual({ preset: 'lift', source: 'site' });
    // A collection's layout, though its sections are at its top level: that is #3506's to decide.
    const withNotes = apply(s, { type: 'collection.create', collectionId: 'notes', name: 'Notes', kind: 'editorial', route: '/notes/', pages: { detail: true, archive: true } }, { type: 'collection.update', collectionId: 'notes', archiveTemplate: 'start' });
    for (const layout of [{ kind: 'template', id: 'notes' }, { kind: 'archive', id: 'notes' }] as OwnerRef[]) {
      const inLayout = place(withNotes, layout, def);
      const tree = layout.kind === 'template' ? inLayout.s.collections.notes.settings.template : inLayout.s.collections.notes.settings.archiveTemplate;
      expect(tree!.rootIds).toContain(inLayout.id);
      expect(resolveEntrance(inLayout.s, layout, inLayout.id)).toEqual(NOTHING);
      expect(resolveEntrance(apply(inLayout.s, appear(layout, inLayout.id, 'fade')), layout, inLayout.id)).toEqual({ preset: 'fade', source: 'node' });
    }
    // What isn't a section or container, and what isn't there, has none.
    const text = Object.values(banner.tree!.nodes).find((n) => n.kind === 'text')!;
    expect(resolveEntrance(s, { kind: 'component', id: banner.id }, text.id)).toEqual(NOTHING);
    expect(resolveEntrance(s, page(s), 'n_missing')).toEqual(NOTHING);
    expect(resolveEntrance(s, { kind: 'page', id: 'p_missing' }, hero)).toEqual(NOTHING);
    expect(resolveEntrance(s, { kind: 'template', id: 'nothing' }, hero)).toEqual(NOTHING);
  });

  it('keeps a turned-off entrance through detach, nesting and making a component of it', () => {
    const { s: start, hero, design, def } = withHero();
    let s = apply(lift(start), appear(design, def.tree!.rootIds[0], 'fade'), appear(page(start), hero, 'none'));
    expect(resolveEntrance(s, page(s), hero)).toEqual({ preset: undefined, source: 'off' });
    // Detached: the container that replaces it keeps it off, where the site's style would reach it.
    const detached = applyOperations(s, [{ type: 'component.detachInstance', owner: page(s), nodeId: hero }]);
    s = detached.state;
    const box = detached.results[0].nodeId as string;
    expect(home(s).nodes[box]).toMatchObject({ kind: 'element', appear: 'none' });
    expect(resolveEntrance(s, page(s), box)).toEqual({ preset: undefined, source: 'off' });
    // Moved inside another top-level container and back out, it is still off (nested, cleared, it has none); cleared at
    // the top, it takes the site's.
    const other = applyOperations(s, [{ type: 'node.insert', owner: page(s), parentId: null, primitive: 'container' }]);
    s = other.state;
    const otherId = other.results[0].nodeId as string;
    s = apply(s, { type: 'node.move', owner: page(s), nodeId: box, parentId: otherId, index: 0 });
    expect((home(s).nodes[box] as ElementNode).appear).toBe('none');
    expect(resolveEntrance(s, page(s), box)).toEqual({ preset: undefined, source: 'off' });
    expect(resolveEntrance(apply(s, appear(page(s), box, null)), page(s), box)).toEqual(NOTHING);
    s = apply(s, { type: 'node.move', owner: page(s), nodeId: box, parentId: null, index: 0 });
    expect(resolveEntrance(s, page(s), box)).toEqual({ preset: undefined, source: 'off' });
    expect(resolveEntrance(apply(s, appear(page(s), box, null)), page(s), box)).toEqual({ preset: 'lift', source: 'site' });
    // Made into a component, its placement keeps it off.
    const made = applyOperations(s, [{ type: 'component.createFromNode', owner: page(s), nodeId: box, name: 'Quiet section' }]);
    const placement = home(made.state).rootIds[home(s).rootIds.indexOf(box)];
    expect(home(made.state).nodes[placement]).toMatchObject({ kind: 'instance', appear: 'none' });
    expect(resolveEntrance(made.state, page(s), placement)).toEqual({ preset: undefined, source: 'off' });
    // The choice is that placement's: another placement of the new design takes the site's.
    const second = place(made.state, page(s), { id: (home(made.state).nodes[placement] as InstanceNode).definitionId });
    expect(resolveEntrance(second.s, page(s), second.id)).toEqual({ preset: 'lift', source: 'site' });
  });
});
