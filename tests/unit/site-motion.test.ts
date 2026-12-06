/**
 * The site's motion style and the entrance resolver (#3490): the operation that sets and clears the style, validated
 * and undone in one step, and the one answer to which entrance a section or container gets and where it comes from: its
 * own choice, then its design's, then the site's, which reaches only the top-level sections of a page or of a
 * collection's entry or archive layout. `none` at each level, the shared header and footer, and the edits that move a
 * turned-off entrance around. A theme's default style (#3510), which a site without its own shows, until it chooses
 * another or turns it off.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ComponentDefinition, ElementNode, InstanceNode, OwnerRef, ProjectState, SiteMotion } from '@shared/types';
import { validateOperation, type EditOperation } from '@shared/ops';
import { siteMotion, sitePageTransition } from '@shared/motion';
import { resolveSiteMotion, themeMotion } from '@catalogue/motion';
import { findTheme, listThemes, registerPacks, type ThemePack } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { inheritedEntrance, resolveEntrance } from '@engine/entrance';
import { GenerationCache } from '@generator/cache';
import { RUNTIME_DIR, STYLES_DIR, entryFile, generateProject, pageFile } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { archiveFile } from '@generator/archive';
import { siteEntries } from '@shared/collections';
import { archivePages } from '@shared/archives';
import { APPEAR_FILE, APPEAR_TIMING, siteEntrances, usesAppear } from '@generator/appear';
import { executeTool, toolsForRun, type ToolHost } from '@agent/tools';
import { ProjectSession } from '../../src/main/project/session';
import { projectDesign, withoutThemeMotion } from './fixtures/packs';
import { BANNER, HERO } from './fixtures/appear-designs';

const home = (s: ProjectState) => s.pages[s.site.homePageId];
const page = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });
const footer: OwnerRef = { kind: 'shell', id: 'footer' };
const header: OwnerRef = { kind: 'shell', id: 'header' };
const apply = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const motion = (value: SiteMotion | null): EditOperation => ({ type: 'token.setMotion', motion: value });
const appear = (owner: OwnerRef, nodeId: string, value: unknown): EditOperation => ({
  type: 'node.setContent',
  owner,
  nodeId,
  field: 'appear',
  value
});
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
  // The site's own style, apart from the one Foundation gives a site without one (below).
  withoutThemeMotion();
  it('validates the operation: an entrance and a speed it knows, or null', () => {
    expect(validateOperation({ type: 'token.setMotion', motion: { entrance: 'lift', speed: 'brisk' } }).ok).toBe(true);
    expect(validateOperation({ type: 'token.setMotion', motion: { entrance: 'none', speed: 'leisurely' } }).ok).toBe(true);
    expect(validateOperation({ type: 'token.setMotion', motion: null }).ok).toBe(true);
    expect(
      validateOperation({ type: 'token.setMotion', motion: { entrance: 'none', speed: 'standard', pageTransition: 'cross-fade' } }).ok
    ).toBe(true);
    expect(validateOperation({ type: 'token.setMotion', motion: { entrance: 'lift', speed: 'standard', pageTransition: 'none' } }).ok).toBe(
      true
    );
    for (const bad of [
      {},
      { motion: 'lift' },
      { motion: { entrance: 'zoom', speed: 'standard' } },
      { motion: { entrance: 'fade', speed: 'slow' } },
      { motion: { entrance: 'fade' } },
      { motion: { entrance: 'fade', speed: 'brisk', delay: 2 } },
      { motion: { entrance: 'fade', speed: 'brisk', pageTransition: 'slide' } }
    ])
      expect(validateOperation({ type: 'token.setMotion', ...bad }).ok, JSON.stringify(bad)).toBe(false);
    // The engine checks for itself what reaches it without the session's validation.
    const s = createStarterState('business', 'Motion Studio', false);
    const raw = (m: unknown) => () => applyOperations(s, [{ type: 'token.setMotion', motion: m } as EditOperation]);
    expect(raw({ entrance: 'zoom', speed: 'standard' })).toThrow(/entrance is none, fade, lift, scale-subtle/);
    expect(raw({ entrance: 'fade', speed: 'slow' })).toThrow(/motion speed is brisk, standard, leisurely/);
    expect(raw({ entrance: 'fade', speed: 'brisk', delay: 2 })).toThrow(/an entrance, a speed and a page transition only, not delay/);
    expect(raw({ entrance: 'fade', speed: 'brisk', pageTransition: 'slide' })).toThrow(/page transition is none, cross-fade/);
    expect(raw(undefined)).toThrow(/an entrance and a speed, or null to remove it/);
    expect(raw('lift')).toThrow(/an entrance and a speed, or null to remove it/);
    expect(raw(['lift', 'brisk'])).toThrow(/an entrance and a speed, or null to remove it/);
  });

  it('sets, replaces and removes the style in the tokens document, and a site without one has none', () => {
    let s = apply(
      createStarterState('business', 'Motion Studio', false),
      { type: 'token.set', tokenId: 'color.brand', value: '#336699' },
      { type: 'token.setColorScheme', mode: 'system' }
    );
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

  it('keeps a cross-fade between pages in the style, and None as no page transition at all (#3511)', () => {
    let s = createStarterState('business', 'Motion Studio', false);
    expect(sitePageTransition(s.tokens)).toBe('none');
    s = apply(s, motion({ entrance: 'none', speed: 'standard', pageTransition: 'cross-fade' }));
    expect(s.tokens.motion).toEqual({ entrance: 'none', speed: 'standard', pageTransition: 'cross-fade' });
    expect(siteMotion(s.tokens)).toEqual({ entrance: 'none', speed: 'standard', pageTransition: 'cross-fade' });
    expect(sitePageTransition(s.tokens)).toBe('cross-fade');
    // A cross-fade alone gives no section an entrance.
    expect(siteEntrances(s, page(s))).toEqual({});
    // The same style again is no change; None is stored as no page transition.
    expect(applyOperations(s, [motion({ entrance: 'none', speed: 'standard', pageTransition: 'cross-fade' })]).state.tokens).toEqual(
      s.tokens
    );
    s = apply(s, motion({ entrance: 'lift', speed: 'standard', pageTransition: 'none' }));
    expect(s.tokens.motion).toEqual({ entrance: 'lift', speed: 'standard' });
    expect(sitePageTransition(s.tokens)).toBe('none');
    // A style without one changes pages at once, as does a hand-edited value the editor doesn't know.
    expect(sitePageTransition({ motion: { entrance: 'lift', speed: 'standard', pageTransition: 'slide' } as unknown as SiteMotion })).toBe(
      'none'
    );
    expect(siteMotion({ motion: { entrance: 'lift', speed: 'standard', pageTransition: 'none' } })).toEqual({
      entrance: 'lift',
      speed: 'standard'
    });
  });

  it('reads a hand-edited style only when the editor knows it, as no style otherwise', () => {
    for (const bad of [
      { entrance: 'zoom', speed: 'standard' },
      { entrance: 'lift' },
      { speed: 'brisk' },
      { entrance: 'lift', speed: 'slow' },
      [],
      'lift',
      null
    ])
      expect(siteMotion({ motion: bad as unknown as SiteMotion }), JSON.stringify(bad)).toBeUndefined();
    expect(siteMotion({ motion: { entrance: 'scale-subtle', speed: 'brisk', extra: 1 } as unknown as SiteMotion })).toEqual({
      entrance: 'scale-subtle',
      speed: 'brisk'
    });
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
      expect(
        (
          await s.apply(
            {
              operations: [
                motion({ entrance: 'lift', speed: 'standard' }),
                { type: 'node.remove', owner: { kind: 'page', id: s.state.site.homePageId }, nodeId: 'n_missing' }
              ]
            },
            { label: 'Refused' }
          )
        ).ok
      ).toBe(false);
      expect(s.state.tokens.motion).toEqual({ entrance: 'fade', speed: 'brisk' });
      expect(entries()).toBe(start + 1);
      // So does one the session's validation refuses.
      expect(
        (
          await s.apply(
            { operations: [{ type: 'token.setMotion', motion: { entrance: 'zoom', speed: 'brisk' } } as unknown as EditOperation] },
            { label: 'Invalid' }
          )
        ).ok
      ).toBe(false);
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

  it('reaches the assistant through update_site_brand, never a raw operation (#3499)', async () => {
    const s = createStarterState('business', 'Motion Studio', false);
    const { tools } = toolsForRun({
      state: s,
      selection: null,
      capabilities: { toolCalling: 'native', contextWindowTokens: 400000 },
      codeEnabled: true,
      definitionOps: true
    });
    const offered = JSON.stringify(tools.find((t) => t.name === 'apply_operations')!.parameters);
    expect(offered).toContain('token.setColorScheme');
    expect(offered).not.toContain('token.setMotion');
    expect(Object.keys((tools.find((t) => t.name === 'update_site_brand')!.parameters as { properties: object }).properties)).toEqual(
      expect.arrayContaining(['motionEntrance', 'motionSpeed'])
    );
    let applied = 0;
    const host = { state: () => s, revision: () => 7, apply: async () => (applied++, { ok: true }) } as unknown as ToolHost;
    // Anywhere in the batch, after an operation it may send.
    const operations = [{ type: 'site.update', tagline: 'Calm rooms' }, motion({ entrance: 'lift', speed: 'standard' })];
    const sent = (await executeTool('apply_operations', JSON.stringify({ expectedRevision: 7, operations }), host, 'c1')).content as {
      error?: { message: string };
    };
    expect(sent.error?.message).toMatch(/token\.setMotion is not available here\. Set the site's motion style with update_site_brand/);
    expect(applied).toBe(0);
  });
});

describe('the site’s motion style in the generated site (#3497)', () => {
  // The site's own style, apart from the one Foundation gives a site without one (below).
  withoutThemeMotion();
  const runtime = `${RUNTIME_DIR}/${APPEAR_FILE}`;
  /** What a page passes or puts on each of its top-level sections, in order: the placement's `so_appear`, or the container's `data-appear`. */
  const given = (files: Map<string, string>, s: ProjectState, pageId = s.site.homePageId) =>
    (files.get(pageFile(s.pages[pageId]))!.match(/\b(?:so_appear=\{"[^"]*"\}|data-appear="[^"]*")/g) ?? []).map((m) =>
      m.replace(/=\{("[^"]*")\}$/, '=$1')
    );
  /** The site plays entrances: the observer's file, its start in the layout and its rules in the site stylesheet. */
  const plays = (files: Map<string, string>) => {
    const parts = [
      files.has(runtime),
      files.get('src/routes/+layout.svelte')!.includes('observeAppear'),
      files.get(`${STYLES_DIR}/site.css`)!.includes('so-appear-wait')
    ];
    expect(new Set(parts).size, 'the observer, its start and its rules go together').toBe(1);
    return parts[0];
  };
  /** The sections of Home that take the site's entrance, as the resolver says. */
  const fromSite = (s: ProjectState) => home(s).rootIds.filter((id) => resolveEntrance(s, page(s), id).source === 'site');

  it('plays the site’s entrance on each top-level section of a page, built in the editor or Foundation’s code', () => {
    const { s: start, hero } = withHero();
    const before = generateProject(start);
    expect(plays(before)).toBe(false);
    expect(given(before, start)).toEqual([]);
    expect(usesAppear(start)).toBe(false);

    const s = lift(start);
    const files = generateProject(s);
    expect(usesAppear(s)).toBe(true);
    expect(plays(files)).toBe(true);
    // Every section of Home takes it: the starter's own (Foundation's code) and the Hero of the project's own.
    const taking = fromSite(s);
    expect(taking).toEqual(home(s).rootIds);
    expect(taking).toContain(hero);
    expect(taking).toContain(codeSection(s));
    expect(given(files, s)).toEqual(taking.map(() => 'so_appear="lift"'));
    // The shared header and footer never take it.
    const LIFT = /so_appear=\{"lift"\}|data-appear="lift"/;
    expect(files.get('src/routes/+layout.svelte')).not.toMatch(LIFT);
    // Nor does the design's own file: what it shows comes from its placement.
    const pageFiles = new Set(s.site.pageOrder.map((id) => pageFile(s.pages[id])));
    expect(
      [...files]
        .filter(([path]) => !pageFiles.has(path) && path.endsWith('.svelte'))
        .filter(([, text]) => LIFT.test(text))
        .map(([path]) => path)
    ).toEqual([]);

    // A top-level container takes it as its own markup; one nested in a section never does.
    const sec = applyOperations(s, [{ type: 'node.insert', owner: page(s), parentId: null, componentId: 'layout.section' }]);
    const sectionId = sec.results[0].nodeId as string;
    const nested = applyOperations(sec.state, [
      { type: 'node.insert', owner: page(s), parentId: sectionId, slot: 'content', primitive: 'stack' }
    ]);
    const box = applyOperations(nested.state, [{ type: 'node.insert', owner: page(s), parentId: null, primitive: 'container' }]);
    const t = box.state;
    const out = generateProject(t);
    expect(given(out, t)).toEqual([...taking.map(() => 'so_appear="lift"'), 'so_appear="lift"', 'data-appear="lift"']);
    // Every other page of the site plays it too.
    for (const id of t.site.pageOrder.filter((p) => p !== t.site.homePageId)) {
      const other = t.pages[id];
      expect(
        given(out, t, id).filter((e) => e.endsWith('"lift"')),
        other.title
      ).toHaveLength(other.rootIds.filter((n) => resolveEntrance(t, { kind: 'page', id }, n).source === 'site').length);
    }
  });

  it('keeps each section’s own choice and its design’s, `none` included, and nothing plays when none comes from anywhere', () => {
    const { s: start, hero, design, def } = withHero();
    const root = def.tree!.rootIds[0];
    const at = (s: ProjectState) => given(generateProject(s), s)[home(s).rootIds.indexOf(hero)];
    const s = lift(start);
    expect(at(s)).toBe('so_appear="lift"');
    // The section's own choice, and its own `none`, which turns its design's off.
    expect(at(apply(s, appear(page(s), hero, 'fade')))).toBe('so_appear="fade"');
    expect(at(apply(s, appear(page(s), hero, 'none')))).toBe('so_appear="none"');
    // The design's own entrance plays from the design, and its `none` leaves the section without one.
    const designFade = apply(s, appear(design, root, 'fade'));
    expect(given(generateProject(designFade), designFade)).toHaveLength(home(s).rootIds.length - 1);
    const designOff = apply(s, appear(design, root, 'none'));
    expect(fromSite(designOff)).not.toContain(hero);
    expect(given(generateProject(designOff), designOff)).toHaveLength(home(s).rootIds.length - 1);

    // The site's own `none`, or every section turned off: nothing plays, and the observer stays out.
    const siteOff = apply(start, motion({ entrance: 'none', speed: 'brisk' }));
    expect(plays(generateProject(siteOff))).toBe(false);
    expect(given(generateProject(siteOff), siteOff)).toEqual([]);
    // Turned off on Home, it still plays on the site's other pages; turned off on every page, nowhere.
    const homeOff = apply(s, ...home(s).rootIds.map((id) => appear(page(s), id, 'none')));
    expect(fromSite(homeOff)).toEqual([]);
    expect(given(generateProject(homeOff), homeOff).filter((e) => e !== 'so_appear="none"')).toEqual([]);
    expect(plays(generateProject(homeOff))).toBe(true);
    const taking = s.site.pageOrder.flatMap((id) =>
      s.pages[id].rootIds
        .filter((n) => resolveEntrance(s, { kind: 'page', id }, n).source === 'site')
        .map((n) => appear({ kind: 'page', id }, n, 'none'))
    );
    expect(taking.length).toBeGreaterThan(home(s).rootIds.length);
    const allOff = apply(s, ...taking);
    expect(usesAppear(allOff)).toBe(false);
    expect(plays(generateProject(allOff))).toBe(false);
  });

  it('leaves out a design whose root places another design its placement turns off', () => {
    // An Outer design whose root places the Hero with `none`, on a site of its own: nothing else plays.
    const { s: start, def: hero } = withHero();
    let s = createStarterState('blank', 'Motion Studio', false);
    s.components[hero.id] = start.components[hero.id];
    const outer: ComponentDefinition = {
      ...structuredClone(hero),
      id: 'proj.outer-aa1aa',
      componentId: 'project.outer',
      name: 'Outer',
      properties: {},
      parts: { root: { nodeId: 'wrap', label: 'Root' } },
      tree: { rootIds: ['wrap'], nodes: { wrap: { id: 'wrap', kind: 'instance', definitionId: hero.id, props: {}, appear: 'none' } } }
    };
    s.components[outer.id] = outer;
    s = place(s, page(s), outer).s;
    s = lift(s);
    expect(fromSite(s)).toEqual([]);
    expect(usesAppear(s)).toBe(false);
    expect(plays(generateProject(s))).toBe(false);
    // The inner design's own entrance, which the outer design turns off, changes nothing.
    const inner = apply(s, appear({ kind: 'component', id: hero.id }, hero.tree!.rootIds[0], 'fade'));
    expect(usesAppear(inner)).toBe(false);
    // Without the outer design's `none`, the site's style reaches it.
    const on = apply(s, appear({ kind: 'component', id: outer.id }, 'wrap', null));
    expect(fromSite(on)).toEqual(home(on).rootIds);
    expect(plays(generateProject(on))).toBe(true);
    expect(given(generateProject(on), on)).toEqual(['so_appear="lift"']);
  });

  it('sets the entrance duration and stagger step through custom properties at the site’s speed', () => {
    const { s: start, hero } = withHero();
    const vars = (s: ProjectState) =>
      generateProject(s)
        .get(`${STYLES_DIR}/site.css`)!
        .match(/:root \{ --so-appear-duration: (\d+)ms; --so-appear-step: (\d+)ms; \}/)
        ?.slice(1)
        .map(Number);
    // A site without a style plays its own entrances at the standard speed, today's 600ms.
    const own = apply(start, appear(page(start), hero, 'fade'));
    expect(vars(own)).toEqual([600, 90]);
    const css = generateProject(own).get(`${STYLES_DIR}/site.css`)!;
    expect(css).toContain('animation: so-appear-fade var(--so-appear-duration) cubic-bezier(0.22, 1, 0.36, 1) backwards;');
    for (let i = 1; i <= 4; i++)
      expect(css).toContain(`[data-appear-step="${i}"] { animation-delay: calc(var(--so-appear-step) * ${i}); }`);
    expect(css).not.toMatch(/\b0\.6s\b|animation-delay: \d/);
    const TIMING = { brisk: [400, 60], standard: [600, 90], leisurely: [800, 120] } as const;
    for (const speed of ['brisk', 'standard', 'leisurely'] as const) {
      expect(APPEAR_TIMING[speed], speed).toEqual({ duration: TIMING[speed][0], step: TIMING[speed][1] });
      expect(vars(apply(start, motion({ entrance: 'lift', speed }))), speed).toEqual(TIMING[speed]);
      // A style that turns the site's entrance off still sets the speed of the ones sections choose.
      expect(vars(apply(own, motion({ entrance: 'none', speed }))), speed).toEqual(TIMING[speed]);
    }
    // There, the speed changes the site stylesheet and nothing else; at the standard speed, not even that.
    const before = generateProject(own);
    for (const speed of ['brisk', 'standard', 'leisurely'] as const) {
      const after = generateProject(apply(own, motion({ entrance: 'none', speed })));
      expect([...after.keys()].sort(), speed).toEqual([...before.keys()].sort());
      const changed = [...before].filter(([path, text]) => after.get(path) !== text).map(([path]) => path);
      expect(changed, speed).toEqual(speed === 'standard' ? [] : [`${STYLES_DIR}/site.css`]);
    }
    // Nothing to play, no rules.
    expect(vars(apply(start, motion({ entrance: 'none', speed: 'brisk' })))).toBeUndefined();
  });

  it('plays a draft’s sections while editing, and leaves them out of the published site', () => {
    let s = createStarterState('blank', 'Motion Studio', false);
    s = apply(s, { type: 'page.create', pageId: 'pg_soon', title: 'Soon', route: '/soon/' } as EditOperation);
    s = apply(
      s,
      { type: 'node.insert', owner: { kind: 'page', id: 'pg_soon' }, parentId: null, primitive: 'container' },
      { type: 'page.update', pageId: 'pg_soon', draft: true }
    );
    s = lift(s);
    expect(plays(generateProject(s))).toBe(true);
    expect(generateProject(s).get(pageFile(s.pages.pg_soon))).toContain('data-appear="lift"');
    expect(plays(generateProject(publishedState(s)))).toBe(false);
  });

  it('follows the style through cached runs, in the website and the editor’s preview', () => {
    const cache = new GenerationCache();
    const { s: start, hero } = withHero();
    const run = (s: ProjectState, on: boolean, preset?: string) => {
      for (const opts of [{}, { instrument: true }]) {
        const files = generateProject(s, opts, cache);
        expect([...files]).toEqual([...generateProject(s, opts)]);
        expect(plays(files)).toBe(on);
        if (preset) expect(given(files, s)[home(s).rootIds.indexOf(hero)]).toBe(`so_appear="${preset}"`);
      }
    };
    run(start, false);
    run(lift(start), true, 'lift');
    run(apply(start, motion({ entrance: 'fade', speed: 'standard' })), true, 'fade');
    run(apply(start, motion({ entrance: 'fade', speed: 'leisurely' })), true, 'fade');
    run(apply(start, motion({ entrance: 'none', speed: 'leisurely' })), false);
    run(apply(lift(start), appear(page(start), hero, 'scale-subtle')), true, 'scale-subtle');
    run(start, false);
  });
});

describe('the site’s motion style on a collection’s layouts (#3506)', () => {
  // The site's own style, apart from the one Foundation gives a site without one (below).
  withoutThemeMotion();
  const runtime = `${RUNTIME_DIR}/${APPEAR_FILE}`;
  const plays = (files: Map<string, string>) => {
    const parts = [
      files.has(runtime),
      files.get('src/routes/+layout.svelte')!.includes('observeAppear'),
      files.get(`${STYLES_DIR}/site.css`)!.includes('so-appear-wait')
    ];
    expect(new Set(parts).size, 'the observer, its start and its rules go together').toBe(1);
    return parts[0];
  };
  const ENTRANCE = /\b(?:so_appear=\{"[^"]*"\}|data-appear="[^"]*")/g;
  /** The entrances a generated file passes or puts on anything, in order. */
  const given = (text: string | undefined) => (text?.match(ENTRANCE) ?? []).map((m) => m.replace(/=\{("[^"]*")\}$/, '=$1'));
  const template: OwnerRef = { kind: 'template', id: 'notes' };
  const archive: OwnerRef = { kind: 'archive', id: 'notes' };
  const layoutOf = (s: ProjectState, owner: OwnerRef) =>
    owner.kind === 'template' ? s.collections.notes.settings.template! : s.collections.notes.settings.archiveTemplate!;
  const entryPage = (files: Map<string, string>, s: ProjectState) => files.get(entryFile(siteEntries(s)[0].route));
  const archivePage = (files: Map<string, string>) => files.get(archiveFile('/notes/'));
  const entry = (): EditOperation[] => [
    { type: 'entry.create', collectionId: 'notes', entryId: 'en_first', title: 'First note', draft: false } as EditOperation
  ];

  /**
   * A blank site whose Home has no sections, with a Notes collection whose entry and archive layouts hold a section
   * each, as they start: the only entrances the site's style can reach are on the layouts.
   */
  function notesSite(pages = { detail: true, archive: true }) {
    const s = apply(
      createStarterState('blank', 'Motion Studio', false),
      { type: 'collection.create', collectionId: 'notes', name: 'Notes', kind: 'editorial', route: '/notes/', pages } as EditOperation,
      ...(pages.archive ? [{ type: 'collection.update', collectionId: 'notes', archiveTemplate: 'start' } as EditOperation] : [])
    );
    expect(home(s).rootIds).toEqual([]);
    return s;
  }

  it('plays the site’s entrance on the top-level sections of an entry layout and an archive layout', () => {
    const start = notesSite();
    expect(siteEntries(start)).toEqual([]);
    expect(usesAppear(start)).toBe(false);
    expect(plays(generateProject(start))).toBe(false);

    // No entry has a page yet, so only the index shows its layout's section.
    const s = lift(start);
    expect(layoutOf(s, archive).rootIds.map((id) => resolveEntrance(s, archive, id).source)).toEqual(['site']);
    expect(usesAppear(s)).toBe(true);
    const files = generateProject(s);
    expect(plays(files)).toBe(true);
    expect(given(archivePage(files))).toEqual(['data-appear="lift"']);
    expect(given(files.get(pageFile(home(s))))).toEqual([]);

    // With an entry, its page shows the entry layout's, and a section placed there takes it as its placement.
    const withEntry = apply(s, ...entry());
    const { s: placed } = place(withEntry, template, projectDesign(withEntry, HERO));
    expect(layoutOf(placed, template).rootIds.map((id) => resolveEntrance(placed, template, id))).toEqual(
      layoutOf(placed, template).rootIds.map(() => ({ preset: 'lift', source: 'site' }))
    );
    const out = generateProject(placed);
    expect(plays(out)).toBe(true);
    expect(given(entryPage(out, placed))).toEqual(['data-appear="lift"', 'so_appear="lift"']);
    // The shared header and footer still never take it.
    expect(given(out.get('src/routes/+layout.svelte'))).toEqual([]);
  });

  it('keeps each layout section’s own choice, `none` included, and the site’s own `none`', () => {
    const s = apply(lift(notesSite()), ...entry());
    for (const owner of [template, archive]) {
      const root = layoutOf(s, owner).rootIds[0];
      const at = (t: ProjectState) => {
        const files = generateProject(t);
        return given(owner.kind === 'template' ? entryPage(files, t) : archivePage(files));
      };
      expect(at(s), owner.kind).toEqual(['data-appear="lift"']);
      expect(at(apply(s, appear(owner, root, 'fade'))), owner.kind).toEqual(['data-appear="fade"']);
      expect(at(apply(s, appear(owner, root, 'none'))), owner.kind).toEqual([]);
      // A container nested in the layout's section takes nothing from the site.
      const inner = applyOperations(s, [{ type: 'node.insert', owner, parentId: root, primitive: 'container' }]).state;
      expect(at(inner), owner.kind).toEqual(['data-appear="lift"']);
    }
    // Both turned off: nothing plays, and the observer stays out.
    const off = apply(
      s,
      appear(template, layoutOf(s, template).rootIds[0], 'none'),
      appear(archive, layoutOf(s, archive).rootIds[0], 'none')
    );
    expect(usesAppear(off)).toBe(false);
    expect(plays(generateProject(off))).toBe(false);
    // The site's own `none`.
    const siteOff = apply(s, motion({ entrance: 'none', speed: 'brisk' }));
    expect(usesAppear(siteOff)).toBe(false);
    expect(plays(generateProject(siteOff))).toBe(false);
  });

  it('ships the observer only while an entry or archive page shows the layout', () => {
    // Pages turned off: the entry and both layouts are kept, and still take the site's entrance, but no page shows them.
    const shown = apply(lift(notesSite()), ...entry());
    expect(usesAppear(shown)).toBe(true);
    const dataOnly = apply(shown, {
      type: 'collection.update',
      collectionId: 'notes',
      pages: { detail: false, archive: false }
    } as EditOperation);
    expect(Object.keys(dataOnly.collections.notes.entries)).toEqual(['en_first']);
    for (const owner of [template, archive])
      expect(
        layoutOf(dataOnly, owner).rootIds.map((id) => resolveEntrance(dataOnly, owner, id).source),
        owner.kind
      ).toEqual(['site']);
    expect(siteEntries(dataOnly)).toEqual([]);
    expect(archivePages(dataOnly)).toEqual([]);
    expect(usesAppear(dataOnly)).toBe(false);
    const off = generateProject(dataOnly);
    expect(plays(off)).toBe(false);
    expect(off.has(archiveFile('/notes/'))).toBe(false);
    // An index whose address a page holds has no archive page, so its layout's section plays nowhere.
    const held = structuredClone(lift(notesSite({ detail: true, archive: true })));
    held.pages[held.site.homePageId].route = '/notes/';
    expect(layoutOf(held, archive).rootIds.map((id) => resolveEntrance(held, archive, id).source)).toEqual(['site']);
    expect(archivePages(held)).toEqual([]);
    expect(usesAppear(held)).toBe(false);
    // Another collection's index showing a layout without an entrance does not turn it on either.
    const other = apply(held, {
      type: 'collection.create',
      collectionId: 'events',
      name: 'Events',
      kind: 'editorial',
      route: '/events/',
      pages: { detail: true, archive: true }
    } as EditOperation);
    expect(archivePages(other).map((a) => a.collectionId)).toEqual(['events']);
    expect(usesAppear(other)).toBe(false);
    // Entry pages without an index: the observer ships for the entries, and only once one has a page.
    const noIndex = lift(notesSite({ detail: true, archive: false }));
    expect(usesAppear(noIndex)).toBe(false);
    const withEntry = apply(noIndex, ...entry());
    expect(usesAppear(withEntry)).toBe(true);
    const files = generateProject(withEntry);
    expect(plays(files)).toBe(true);
    expect(given(entryPage(files, withEntry))).toEqual(['data-appear="lift"']);
    // A draft entry has a page while editing, and none in the published site.
    const draft = apply(noIndex, {
      type: 'entry.create',
      collectionId: 'notes',
      entryId: 'en_soon',
      title: 'Soon',
      draft: true
    } as EditOperation);
    expect(usesAppear(draft)).toBe(true);
    expect(plays(generateProject(publishedState(draft)))).toBe(false);
  });

  it('follows the style through cached runs, in the website and the editor’s preview', () => {
    const cache = new GenerationCache();
    const start = apply(notesSite(), ...entry());
    const run = (s: ProjectState, preset: string | undefined) => {
      for (const opts of [{}, { instrument: true }]) {
        const files = generateProject(s, opts, cache);
        expect([...files]).toEqual([...generateProject(s, opts)]);
        expect(plays(files)).toBe(!!preset);
        if (preset) {
          expect(given(entryPage(files, s)).at(0)).toBe(`data-appear="${preset}"`);
          expect(given(archivePage(files)).at(0)).toBe(`data-appear="${preset}"`);
        }
      }
    };
    run(start, undefined);
    run(lift(start), 'lift');
    run(apply(start, motion({ entrance: 'fade', speed: 'leisurely' })), 'fade');
    run(apply(start, motion({ entrance: 'none', speed: 'leisurely' })), undefined);
    run(start, undefined);
  });
});

describe('the entrance a section or container gets', () => {
  // The site's own style, apart from the one Foundation gives a site without one (below).
  withoutThemeMotion();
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
    for (const chosen of ['fade', 'none'])
      expect(follow(apply(s, appear(page(s), hero, chosen)))).toEqual({ preset: 'lift', source: 'site' });
    const still = apply(s, motion({ entrance: 'none', speed: 'standard' }), appear(page(s), hero, 'fade'));
    expect(follow(still)).toEqual({ preset: undefined, source: 'site' });
    expect(follow(apply(s, appear(design, def.tree!.rootIds[0], 'none'), appear(page(s), hero, 'fade')))).toEqual({
      preset: undefined,
      source: 'design'
    });
    s = apply(s, appear(design, def.tree!.rootIds[0], 'scale-subtle'), appear(page(s), hero, 'fade'));
    expect(resolveEntrance(s, page(s), hero)).toEqual({ preset: 'fade', source: 'node' });
    expect(follow(s)).toEqual({ preset: 'scale-subtle', source: 'design' });
    expect(inheritedEntrance(s, page(s), 'gone')).toEqual(NOTHING);
  });

  it('follows a design whose root places another design, `none` included', () => {
    const { s: start, def: hero } = withHero();
    let s = lift(start);
    // An outer design whose root is a placement of the Hero.
    const outer: ComponentDefinition = {
      ...structuredClone(hero),
      id: 'proj.outer-aa1aa',
      componentId: 'project.outer',
      name: 'Outer',
      properties: {},
      parts: { root: { nodeId: 'wrap', label: 'Root' } },
      tree: { rootIds: ['wrap'], nodes: { wrap: { id: 'wrap', kind: 'instance', definitionId: hero.id, props: {} } } }
    };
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
    expect(at(apply(s, appear({ kind: 'component', id: hero.id }, hero.tree!.rootIds[0], 'none')))).toEqual({
      preset: undefined,
      source: 'design'
    });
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
    for (const source of [
      "<script>let { so_appear = 'fade' } = $props();</script>\n<section data-appear={so_appear}>Hi</section>",
      '<section>Hi</section>'
    ]) {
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
    expect(resolveEntrance(apply(s, appear(design, root, null), motion({ entrance: 'none', speed: 'standard' })), page(s), hero)).toEqual({
      preset: undefined,
      source: 'site'
    });
    // A top-level container turns off the site's.
    const r = applyOperations(s, [{ type: 'node.insert', owner: page(s), parentId: null, primitive: 'container' }]);
    const box = r.results[0].nodeId as string;
    expect(resolveEntrance(r.state, page(s), box)).toEqual({ preset: 'fade', source: 'site' });
    expect(resolveEntrance(apply(r.state, motion({ entrance: 'none', speed: 'brisk' })), page(s), box)).toEqual({
      preset: undefined,
      source: 'site'
    });
    const off = apply(r.state, appear(page(s), box, 'none'));
    expect((home(off).nodes[box] as ElementNode).appear).toBe('none');
    expect(resolveEntrance(off, page(s), box)).toEqual({ preset: undefined, source: 'off' });
  });

  it('reaches only the top-level sections of a page or collection layout: never the shared header or footer, or anything nested', () => {
    const { s: start, def } = withHero();
    let s = lift(start);
    // The starter's header and footer, whose code takes no entrance of the editor's.
    for (const part of [header, footer])
      for (const id of s.site.shell[part.id as 'header' | 'footer'].rootIds) expect(resolveEntrance(s, part, id)).toEqual(NOTHING);
    // A section that could take one, in the footer and the header: only what it chooses itself.
    for (const part of [header, footer]) {
      const placed = place(s, part, def);
      expect(resolveEntrance(placed.s, part, placed.id)).toEqual(NOTHING);
      expect(resolveEntrance(apply(placed.s, appear(part, placed.id, 'fade')), part, placed.id)).toEqual({
        preset: 'fade',
        source: 'node'
      });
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
    expect(resolveEntrance(apply(s, appear(page(s), stack, 'scale-subtle')), page(s), stack)).toEqual({
      preset: 'scale-subtle',
      source: 'node'
    });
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
    const hero = home(s).rootIds.find(
      (id) => home(s).nodes[id].kind === 'instance' && (home(s).nodes[id] as InstanceNode).definitionId === def.id
    )!;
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
    // A collection's entry and archive layouts take it on their own top-level sections, as a page does (#3506), and
    // never on what is nested in them.
    const withNotes = apply(
      s,
      {
        type: 'collection.create',
        collectionId: 'notes',
        name: 'Notes',
        kind: 'editorial',
        route: '/notes/',
        pages: { detail: true, archive: true }
      },
      { type: 'collection.update', collectionId: 'notes', archiveTemplate: 'start' }
    );
    for (const layout of [
      { kind: 'template', id: 'notes' },
      { kind: 'archive', id: 'notes' }
    ] as OwnerRef[]) {
      const inLayout = place(withNotes, layout, def);
      const tree =
        layout.kind === 'template' ? inLayout.s.collections.notes.settings.template : inLayout.s.collections.notes.settings.archiveTemplate;
      expect(tree!.rootIds).toContain(inLayout.id);
      expect(resolveEntrance(inLayout.s, layout, inLayout.id)).toEqual({ preset: 'lift', source: 'site' });
      expect(resolveEntrance(apply(inLayout.s, appear(layout, inLayout.id, 'fade')), layout, inLayout.id)).toEqual({
        preset: 'fade',
        source: 'node'
      });
      expect(resolveEntrance(apply(inLayout.s, appear(layout, inLayout.id, 'none')), layout, inLayout.id)).toEqual({
        preset: undefined,
        source: 'off'
      });
      // Its design's own choice comes before the site's, `none` included.
      const root = def.tree!.rootIds[0];
      const design: OwnerRef = { kind: 'component', id: def.id };
      expect(resolveEntrance(apply(inLayout.s, appear(design, root, 'fade')), layout, inLayout.id)).toEqual({
        preset: 'fade',
        source: 'design'
      });
      expect(resolveEntrance(apply(inLayout.s, appear(design, root, 'none')), layout, inLayout.id)).toEqual({
        preset: undefined,
        source: 'design'
      });
      const inner = applyOperations(inLayout.s, [
        { type: 'node.insert', owner: layout, parentId: tree!.rootIds[0], primitive: 'container' }
      ]);
      expect(resolveEntrance(inner.state, layout, inner.results[0].nodeId as string)).toEqual(NOTHING);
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

describe('a theme’s default motion style (#3510)', () => {
  const LIFT: SiteMotion = { entrance: 'lift', speed: 'standard' };
  const css = (s: ProjectState) => generateProject(s).get(`${STYLES_DIR}/site.css`)!;
  const duration = (s: ProjectState) => Number(css(s).match(/--so-appear-duration: (\d+)ms/)?.[1]);
  const homeGets = (s: ProjectState) => home(s).rootIds.map((id) => resolveEntrance(s, page(s), id));

  it('is Lift at the standard speed for Foundation and its fixture, which every starter and kit follows without a style of its own', () => {
    expect(findTheme('foundation')!.defaults?.motion).toEqual(LIFT);
    expect(themeMotion('foundation-alt')).toEqual(LIFT);
    const starters = ['blank', ...findTheme('foundation')!.siteKits!.map((k) => k.id)];
    expect(starters.length).toBeGreaterThan(2);
    for (const id of starters) {
      const s = createStarterState(id, 'Motion Studio', id !== 'blank');
      expect(Object.hasOwn(s.tokens, 'motion'), id).toBe(false);
      expect(resolveSiteMotion(s), id).toEqual({ motion: LIFT, source: 'theme' });
    }
  });

  it('plays on the top-level sections of a new site’s pages, from the site, as a style of its own would', () => {
    const { s, hero } = withHero();
    expect(homeGets(s).every((r) => r.preset === 'lift' && r.source === 'site')).toBe(true);
    expect(siteEntrances(s, page(s))[hero]).toBe('lift');
    expect(usesAppear(s)).toBe(true);
    const files = generateProject(s);
    expect(files.get(pageFile(home(s)))).toContain('so_appear={"lift"}');
    expect(files.has(`${RUNTIME_DIR}/${APPEAR_FILE}`)).toBe(true);
    // The same site with that style as its own generates the same files.
    expect([...generateProject(apply(s, motion(LIFT)))]).toEqual([...files]);
    // A section's own choice and its design's still come first.
    expect(resolveEntrance(apply(s, appear(page(s), hero, 'none')), page(s), hero)).toEqual({ preset: undefined, source: 'off' });
  });

  it('gives way to the site’s own style, `none` included, and comes back once the site’s own is removed', () => {
    const { s: start, hero } = withHero();
    expect(duration(start)).toBe(600);
    // Another entrance and speed of its own.
    const fade = apply(start, motion({ entrance: 'fade', speed: 'brisk' }));
    expect(resolveSiteMotion(fade)).toEqual({ motion: { entrance: 'fade', speed: 'brisk' }, source: 'site' });
    expect(resolveEntrance(fade, page(fade), hero)).toEqual({ preset: 'fade', source: 'site' });
    expect(duration(fade)).toBe(400);
    // Turned off: the site's `none`, at the speed its sections' own entrances play.
    const off = apply(start, motion({ entrance: 'none', speed: 'leisurely' }));
    expect(homeGets(off).every((r) => r.preset === undefined && r.source === 'site')).toBe(true);
    expect(siteEntrances(off, page(off))).toEqual({});
    expect(usesAppear(off)).toBe(false);
    expect(duration(apply(off, appear(page(off), hero, 'fade')))).toBe(800);
    // Removed: the theme's again.
    const back = apply(off, motion(null));
    expect(resolveSiteMotion(back)).toEqual({ motion: LIFT, source: 'theme' });
    expect(siteEntrances(back, page(back))[hero]).toBe('lift');
  });

  it('follows the theme through cached runs as the site sets and removes its own style', () => {
    const cache = new GenerationCache();
    const { s: start, hero } = withHero();
    const run = (s: ProjectState, preset: string | null) => {
      for (const opts of [{}, { instrument: true }]) {
        const files = generateProject(s, opts, cache);
        expect([...files]).toEqual([...generateProject(s, opts)]);
        expect(files.get(pageFile(home(s)))!.includes(`so_appear={"${preset}"}`), String(preset)).toBe(preset !== null);
        expect(files.has(`${RUNTIME_DIR}/${APPEAR_FILE}`)).toBe(preset !== null);
      }
    };
    run(start, 'lift');
    run(apply(start, motion({ entrance: 'none', speed: 'standard' })), null);
    run(apply(start, motion({ entrance: 'scale-subtle', speed: 'standard' })), 'scale-subtle');
    run(start, 'lift');
    expect(siteEntrances(start, page(start))[hero]).toBe('lift');
  });

  it('reaches the top-level sections of a collection’s entry and archive layouts', () => {
    const s = apply(
      createStarterState('blank', 'Motion Studio', false),
      {
        type: 'collection.create',
        collectionId: 'notes',
        name: 'Notes',
        kind: 'editorial',
        route: '/notes/',
        pages: { detail: true, archive: true }
      } as EditOperation,
      { type: 'collection.update', collectionId: 'notes', archiveTemplate: 'start' } as EditOperation,
      { type: 'entry.create', collectionId: 'notes', entryId: 'en_first', title: 'First note', draft: false } as EditOperation
    );
    expect(home(s).rootIds).toEqual([]);
    for (const owner of [
      { kind: 'template', id: 'notes' },
      { kind: 'archive', id: 'notes' }
    ] as OwnerRef[]) {
      const tree = owner.kind === 'template' ? s.collections.notes.settings.template! : s.collections.notes.settings.archiveTemplate!;
      expect(tree.rootIds.length, owner.kind).toBeGreaterThan(0);
      expect(
        tree.rootIds.map((id) => siteEntrances(s, owner)[id]),
        owner.kind
      ).toEqual(tree.rootIds.map(() => 'lift'));
    }
    const files = generateProject(s);
    expect(files.get(archiveFile('/notes/'))).toMatch(/so_appear=\{"lift"\}|data-appear="lift"/);
    expect(files.get(entryFile(siteEntries(s)[0].route))).toMatch(/so_appear=\{"lift"\}|data-appear="lift"/);
  });

  it('is put back by Reset all, which removes the site’s own style with the rest', () => {
    const { s: start } = withHero();
    const own = apply(start, motion({ entrance: 'none', speed: 'brisk' }), { type: 'token.set', tokenId: 'color.brand', value: '#336699' });
    const reset = apply(own, { type: 'token.resetAll' });
    expect(Object.hasOwn(reset.tokens, 'motion')).toBe(false);
    expect(resolveSiteMotion(reset)).toEqual({ motion: LIFT, source: 'theme' });
  });

  describe('on themes that declare another style, or none', () => {
    // Foundation under other IDs: one designed to fade in slowly, one without a default motion style.
    let kept: ThemePack[] = [];
    beforeAll(() => {
      kept = [...listThemes()];
      const foundation = findTheme('foundation')!;
      registerPacks([
        ...kept,
        { ...foundation, id: 'still', name: 'Still', defaults: { siteKit: foundation.defaults?.siteKit } },
        { ...foundation, id: 'calm', name: 'Calm', defaults: { motion: { entrance: 'fade', speed: 'leisurely' } } }
      ]);
    });
    afterAll(() => registerPacks(kept));
    const still = (s: ProjectState): ProjectState => ({ ...s, site: { ...s.site, themeId: 'still' } });
    const calm = (s: ProjectState): ProjectState => ({ ...s, site: { ...s.site, themeId: 'calm' } });

    it('plays the theme’s own entrance at the theme’s own speed', () => {
      const { s: start, hero } = withHero();
      const s = calm(start);
      expect(resolveSiteMotion(s)).toEqual({ motion: { entrance: 'fade', speed: 'leisurely' }, source: 'theme' });
      expect(resolveEntrance(s, page(s), hero)).toEqual({ preset: 'fade', source: 'site' });
      expect(siteEntrances(s, page(s))[hero]).toBe('fade');
      expect(duration(s)).toBe(800);
      // A style of the site's own still wins.
      expect(resolveEntrance(calm(apply(start, motion({ entrance: 'lift', speed: 'brisk' }))), page(s), hero)).toEqual({
        preset: 'lift',
        source: 'site'
      });
      expect(duration(calm(apply(start, motion({ entrance: 'lift', speed: 'brisk' }))))).toBe(400);
    });

    it('shows no style until the site chooses one, and the site’s own applies as on any theme', () => {
      const { s: start, hero } = withHero();
      const s = still(start);
      expect(themeMotion('still')).toBeUndefined();
      expect(resolveSiteMotion(s)).toBeUndefined();
      expect(resolveEntrance(s, page(s), hero)).toEqual(NOTHING);
      expect(homeGets(s).filter((r) => r.source === 'site')).toEqual([]);
      expect(siteEntrances(s, page(s))).toEqual({});
      const own = still(apply(start, motion({ entrance: 'scale-subtle', speed: 'brisk' })));
      expect(resolveSiteMotion(own)).toEqual({ motion: { entrance: 'scale-subtle', speed: 'brisk' }, source: 'site' });
      expect(resolveEntrance(own, page(own), hero)).toEqual({ preset: 'scale-subtle', source: 'site' });
      expect(siteEntrances(own, page(own))[hero]).toBe('scale-subtle');
      // A theme ID no installed pack has declares nothing either.
      expect(resolveSiteMotion({ ...s, site: { ...s.site, themeId: 'gone' } })).toBeUndefined();
    });
  });
});
