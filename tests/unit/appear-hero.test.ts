/**
 * Foundation's heroes revealing their heading word by word (#3503): each hero's Heading entrance property, set like any
 * other from the Inspector and by the AI, marks its heading with the word reveal (#3495). The site's entrances turn on,
 * and the page leaves plain HTML, only while a placement chooses it: the gate in each hero's markup is read per
 * placement, so a site whose heroes all leave it off is generated without entrances and keeps its plain-HTML pages.
 */
import { describe, expect, it } from 'vitest';
import { expectWithinMs } from './helpers/calibrated-ms';
import type { ComponentDefinition, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { GenerationCache } from '@generator/cache';
import { RUNTIME_DIR, STYLES_DIR, generateProject, pageFile } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { APPEAR_FILE, codeEntrances, gateOpen, usesAppear } from '@generator/appear';
import { staticHtmlVerdict, staticPageIds } from '@generator/static-pages';
import { componentDetail } from '@agent/context';
import { renderRoute } from './fixtures/render-route';
import { withoutThemeMotion } from './fixtures/packs';

// What these tests check stands apart from the motion style Foundation gives a site without its own (#3510).
withoutThemeMotion();

const HEROES = ['hero.centered', 'hero.split', 'hero.screenshot'] as const;
const GATE = "data-appear={headingEntrance === 'words' ? 'words' : undefined}";
const runtime = `${RUNTIME_DIR}/${APPEAR_FILE}`;
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const pageOwner = (id: string): OwnerRef => ({ kind: 'page', id });

/** A blank site whose Home places the hero alone, asking for plain HTML, and that placement. */
function withHero(componentId: string) {
  let s = createStarterState('blank', 'Hero Studio', false);
  const home = s.site.homePageId;
  s = apply(s, [{ type: 'node.insert', owner: pageOwner(home), componentId }]);
  s.pages[home].preferStaticHtml = true;
  const page = s.pages[home];
  const hero = page.rootIds
    .map((id) => page.nodes[id] as InstanceNode)
    .find((n) => s.components[n.definitionId]?.componentId === componentId)!;
  return { s, hero, def: s.components[hero.definitionId] };
}
const reveal = (s: ProjectState, nodeId: string, value: unknown = 'words', page = s.site.homePageId): ProjectState =>
  apply(s, [{ type: 'instance.setProp', owner: pageOwner(page), nodeId, prop: 'headingEntrance', value }]);

/** Whether the generated site has its entrances: the observer, its start in the layout and its rules. */
function entrances(files: Map<string, string>): boolean {
  const on = files.has(runtime);
  expect(files.get('src/routes/+layout.svelte')!.includes('observeAppear')).toBe(on);
  expect(files.get(`${STYLES_DIR}/site.css`)!.includes('so-appear-word')).toBe(on);
  return on;
}

describe.each(HEROES)("Foundation's %s heading entrance", (componentId) => {
  it('offers the Heading entrance as a property, None by default, which the AI reads with the component', () => {
    const { def } = withHero(componentId);
    expect(def.properties.headingEntrance).toMatchObject({
      type: 'enum',
      default: 'none',
      group: 'Text',
      options: [
        { value: 'none', label: 'None' },
        { value: 'words', label: 'Words' }
      ]
    });
    expect(def.properties.headingEntrance.description).toMatch(/one after another/);
    const detail = componentDetail(def) as { properties: Record<string, unknown> };
    expect(detail.properties.headingEntrance).toMatchObject({ type: 'enum', label: 'Heading entrance', options: ['none', 'words'] });
    // The gate the Builder reads per placement, on the heading itself, and nothing that shows an entrance always.
    expect(def.source).toContain(GATE);
    expect(codeEntrances(def)).toMatchObject({ always: false, gates: [{ prop: 'headingEntrance', preset: 'words' }] });
  });

  it('leaves a site whose hero keeps it off without entrances, served as plain HTML', () => {
    const { s, def, hero } = withHero(componentId);
    expect(usesAppear(s)).toBe(false);
    expect(staticHtmlVerdict(s, s.site.homePageId)).toEqual({ static: true });
    for (const instrument of [false, true]) {
      const files = generateProject(s, { instrument });
      expect(entrances(files)).toBe(false);
      // The gate is there, dormant: it marks nothing while the property says none.
      expect(files.get(defFile(def))).toContain(GATE);
    }
    const none = reveal(s, hero.id, 'none');
    expect(usesAppear(none)).toBe(false);
    expect(staticHtmlVerdict(none, none.site.homePageId)).toEqual({ static: true });
  });

  it('turns the entrances on and the page off plain HTML for a placement that chooses Words', () => {
    const { s, hero } = withHero(componentId);
    const on = reveal(s, hero.id);
    expect((on.pages[on.site.homePageId].nodes[hero.id] as InstanceNode).props.headingEntrance).toBe('words');
    expect(usesAppear(on)).toBe(true);
    for (const instrument of [false, true]) expect(entrances(generateProject(on, { instrument }))).toBe(true);
    expect(staticHtmlVerdict(on, on.site.homePageId)).toMatchObject({ static: false, blocker: 'appear' });
    expect(staticPageIds(on)).not.toContain(on.site.homePageId);
  });

  it('refuses a value that is not one of its options', () => {
    const { s, hero } = withHero(componentId);
    expect(() => reveal(s, hero.id, 'letters')).toThrow(/must be one of none, words/);
    expect(() => reveal(s, hero.id, 'settle')).toThrow(/must be one of none, words/);
  });

  it('marks only the heading, its text as written, while a placement chooses Words', async () => {
    const { s, hero } = withHero(componentId);
    const route = (state: ProjectState) => renderRoute(generateProject(state), pageFile(state.pages[state.site.homePageId]));
    const off = await route(s);
    expect(off).not.toMatch(/data-appear=/);
    const on = await route(reveal(s, hero.id));
    const marked = [...on.matchAll(/<(h[1-6])\b[^>]*data-appear="words"[^>]*>([^<]*)<\/\1>/g)];
    expect(marked).toHaveLength(1);
    expect(marked[0][1]).toBe('h1');
    expect(marked[0][0]).toContain('hero__heading');
    expect(marked[0][2].trim().split(/\s+/).length).toBeGreaterThan(1);
    // Nothing else on the page is marked: the section takes only its placement's own entrance.
    expect(on.match(/data-appear=/g)).toHaveLength(1);
  });
});

describe('gated entrances read per placement', () => {
  it('reads each placement’s own choice, on any page, in either order', () => {
    const { s, hero } = withHero('hero.centered');
    const about = s.site.pageOrder.find((id) => id !== s.site.homePageId);
    let state = s;
    let second = about;
    if (!second) {
      state = apply(state, [{ type: 'page.create', title: 'About', route: '/about/' } as EditOperation]);
      second = state.site.pageOrder.find((id) => id !== state.site.homePageId)!;
    }
    state = apply(state, [{ type: 'node.insert', owner: pageOwner(second), componentId: 'hero.centered' }]);
    state.pages[second].preferStaticHtml = true;
    const other = state.pages[second].rootIds
      .map((id) => state.pages[second].nodes[id] as InstanceNode)
      .find((n) => n.definitionId === hero.definitionId)!;
    expect(usesAppear(state)).toBe(false);
    // One placement reveals, the other stays off: each page gets its own verdict, whichever is asked first.
    const homeOn = reveal(state, hero.id);
    expect(staticPageIds(homeOn)).toEqual([second]);
    expect(staticHtmlVerdict(homeOn, second)).toEqual({ static: true });
    expect(staticHtmlVerdict(homeOn, homeOn.site.homePageId)).toMatchObject({ static: false, blocker: 'appear' });
    const otherOn = reveal(state, other.id, 'words', second);
    expect(staticHtmlVerdict(otherOn, otherOn.site.homePageId)).toEqual({ static: true });
    expect(staticHtmlVerdict(otherOn, second)).toMatchObject({ static: false, blocker: 'appear' });
    expect(staticPageIds(otherOn)).toEqual([otherOn.site.homePageId]);
    expect(usesAppear(homeOn) && usesAppear(otherOn)).toBe(true);
  });

  it('reads an empty value as the property’s default, and counts a value bound to something else', () => {
    const { s, def, hero } = withHero('hero.split');
    const props = (s.pages[s.site.homePageId].nodes[hero.id] as InstanceNode).props;
    delete props.headingEntrance;
    expect(gateOpen(def, props)).toBe(false);
    const wordsByDefault: ComponentDefinition = {
      ...def,
      properties: { ...def.properties, headingEntrance: { ...def.properties.headingEntrance, default: 'words' } as never }
    };
    expect(gateOpen(wordsByDefault, props)).toBe(true);
    expect(gateOpen(wordsByDefault, { headingEntrance: null })).toBe(true);
    expect(gateOpen(def, { headingEntrance: { $prop: 'entrance' } })).toBe(true);
    props.headingEntrance = { $prop: 'entrance' };
    expect(usesAppear(s)).toBe(true);
    expect(staticHtmlVerdict(s, s.site.homePageId)).toMatchObject({ static: false, blocker: 'appear' });
  });

  it('treats a gate on a name the component does not declare as an entrance its markup always shows', () => {
    const { s, def } = withHero('hero.screenshot');
    s.components[def.id] = { ...def, source: def.source!.replace(GATE, "data-appear={look === 'words' ? 'words' : undefined}") };
    expect(codeEntrances(s.components[def.id]).always).toBe(true);
    expect(usesAppear(s)).toBe(true);
  });

  it('counts code that places a hero, recorded as a dependency or passing Words on', () => {
    const { s, def, hero } = withHero('hero.centered');
    const home = s.pages[s.site.homePageId];
    home.rootIds = home.rootIds.filter((id) => id !== hero.id);
    delete home.nodes[hero.id];
    expect(usesAppear(s)).toBe(false);
    const outer: ComponentDefinition = {
      ...def,
      id: 'cmp_outer',
      componentId: 'project.outer',
      properties: {},
      source: '<script>import H from "./h.svelte";</script>\n<H />',
      dependencies: [def.id]
    };
    s.components[outer.id] = outer;
    home.nodes.n_outer = { id: 'n_outer', kind: 'instance', definitionId: outer.id, props: {} } as InstanceNode;
    home.rootIds.push('n_outer');
    expect(usesAppear(s)).toBe(true);
    // Not recorded, but handing Words on.
    for (const pass of [
      '<H headingEntrance="words" />',
      "<H headingEntrance={'words'} />",
      '<H headingEntrance={`words`} />',
      "<H {...{ headingEntrance: 'words' }} />",
      '<svelte:component this={H} headingEntrance="words" />',
      '<heroes.Centered headingEntrance="words" />',
      "<H heading={count > 1 ? 'Our homes' : 'Our home'} headingEntrance=\"words\" />"
    ]) {
      s.components[outer.id] = { ...outer, source: `<script>import H from "./h.svelte";</script>\n${pass}`, dependencies: undefined };
      expect(usesAppear(s), pass).toBe(true);
    }
    // Nested braces and a > before the preset, read in one pass.
    s.components[outer.id] = {
      ...outer,
      source: `<script>import H from "./h.svelte";</script>\n<H heading={count > 1 ? title({ plural: true }) : 'Welcome'} headingEntrance="words" />`,
      dependencies: undefined
    };
    expect(usesAppear(s)).toBe(true);
    // A long tag with no preset is read at once, not one way after another.
    const long = `<Panel ${Array.from({ length: 40 }, (_, i) => `p${i}={${i}}`).join(' ')} {...{ a: { b: 1 } }} />\n<script>const gap =${' '.repeat(60_000)}0;</script>`;
    expectWithinMs(200, () => {
      // A new definition per attempt, so a retry scans the source again instead of reading the cached answer.
      s.components[outer.id] = { ...outer, source: `<script>let { look = 'none' } = $props();</script>\n${long}`, dependencies: undefined };
      expect(usesAppear(s)).toBe(false);
    });
    // Comparing with it, or saying the word in text, passes nothing.
    for (const quiet of [
      "<p>{look === 'words' ? 'yes' : 'no'}</p>",
      "<p>{look == 'words' ? 'yes' : 'no'}</p>",
      "<p>{look !== 'words' ? 'yes' : 'no'}</p>",
      '<p>A few words</p>',
      "<p>{look <= 'words'}</p>"
    ]) {
      s.components[outer.id] = {
        ...outer,
        source: `<script>let { look = 'none' } = $props();</script>\n${quiet}`,
        dependencies: undefined
      };
      expect(usesAppear(s), quiet).toBe(false);
    }
  });

  it('reads every gate a component declares, once each, for words, lines and settle alike', () => {
    const { def } = withHero('hero.centered');
    const gates = [
      "data-appear={headingEntrance === 'words' ? 'words' : undefined}",
      'data-appear={headingEntrance === "words" ? "words" : undefined}',
      "data-appear={pictureEntrance === 'settle' ? 'settle' : undefined}"
    ];
    const multi: ComponentDefinition = {
      ...def,
      properties: {
        ...def.properties,
        pictureEntrance: {
          type: 'enum',
          label: 'Picture entrance',
          default: 'none',
          options: [
            { value: 'none', label: 'None' },
            { value: 'settle', label: 'Settle in' }
          ]
        } as never
      },
      source: `${def.source}\n<p ${gates[1]}>a</p><img ${gates[2]} alt="" />`
    };
    expect(multi.source).toContain(gates[0]);
    expect(codeEntrances(multi)).toMatchObject({
      always: false,
      gates: [
        { prop: 'headingEntrance', preset: 'words' },
        { prop: 'pictureEntrance', preset: 'settle' }
      ]
    });
    expect(gateOpen(multi, { headingEntrance: 'none', pictureEntrance: 'none' })).toBe(false);
    expect(gateOpen(multi, { headingEntrance: 'words', pictureEntrance: 'none' })).toBe(true);
    expect(gateOpen(multi, { headingEntrance: 'none', pictureEntrance: 'settle' })).toBe(true);
    expect(gateOpen(multi, { headingEntrance: 'none', pictureEntrance: 'words' })).toBe(false);
    expect(gateOpen(multi, { headingEntrance: 'none', pictureEntrance: { $entry: 'field.entrance' } })).toBe(true);
    // A heading gated on its line reveal is read as its word reveal is.
    const lines: ComponentDefinition = {
      ...def,
      properties: {
        ...def.properties,
        titleEntrance: {
          type: 'enum',
          label: 'Title entrance',
          default: 'none',
          options: [
            { value: 'none', label: 'None' },
            { value: 'lines', label: 'Lines' }
          ]
        } as never
      },
      source: `${def.source}\n<h2 data-appear={titleEntrance === 'lines' ? 'lines' : undefined}>b</h2>`
    };
    expect(codeEntrances(lines)).toMatchObject({
      always: false,
      gates: [
        { prop: 'headingEntrance', preset: 'words' },
        { prop: 'titleEntrance', preset: 'lines' }
      ]
    });
    expect(gateOpen(lines, { headingEntrance: 'none', titleEntrance: 'none' })).toBe(false);
    expect(gateOpen(lines, { headingEntrance: 'none', titleEntrance: 'lines' })).toBe(true);
  });

  it('reads a definition changed in place again', () => {
    const { s, def } = withHero('hero.split');
    expect(usesAppear(s)).toBe(false);
    def.source = def.source!.replace(GATE, 'data-appear="words"');
    expect(codeEntrances(def).always).toBe(true);
    expect(usesAppear(s)).toBe(true);
  });

  it('counts a hero inside a design that code places, and reads each hero once however many ways it is reached', () => {
    const { s, def, hero } = withHero('hero.centered');
    const home = s.pages[s.site.homePageId];
    home.rootIds = home.rootIds.filter((id) => id !== hero.id);
    delete home.nodes[hero.id];
    // A design holding the hero, placed twice by another design, which code places.
    const inner: ComponentDefinition = {
      id: 'cmp_inner',
      kind: 'managed',
      componentId: 'project.inner',
      name: 'Inner',
      owner: 'project',
      properties: {},
      parts: {},
      tree: { rootIds: ['h'], nodes: { h: { ...structuredClone(hero), id: 'h' } } }
    } as unknown as ComponentDefinition;
    const twice: ComponentDefinition = {
      ...inner,
      id: 'cmp_twice',
      componentId: 'project.twice',
      tree: {
        rootIds: ['a', 'b'],
        nodes: {
          a: { id: 'a', kind: 'instance', definitionId: inner.id, props: {} },
          b: { id: 'b', kind: 'instance', definitionId: inner.id, props: {} }
        }
      }
    } as unknown as ComponentDefinition;
    const outer: ComponentDefinition = {
      ...def,
      id: 'cmp_outer',
      componentId: 'project.outer',
      properties: {},
      source: '<script>import T from "./t.svelte";</script>\n<T />',
      dependencies: [twice.id]
    };
    Object.assign(s.components, { [inner.id]: inner, [twice.id]: twice, [outer.id]: outer });
    home.nodes.n_outer = { id: 'n_outer', kind: 'instance', definitionId: outer.id, props: {} } as InstanceNode;
    home.rootIds.push('n_outer');
    expect(usesAppear(s)).toBe(false);
    (inner.tree!.nodes.h as InstanceNode).props.headingEntrance = 'words';
    expect(usesAppear(s)).toBe(true);
  });

  it('turns the entrances on and off again across cached runs as the placement’s choice changes', () => {
    const cache = new GenerationCache();
    const { s, hero } = withHero('hero.split');
    const on = reveal(s, hero.id);
    const off = reveal(on, hero.id, 'none');
    for (const [state, want] of [
      [s, false],
      [on, true],
      [off, false],
      [on, true]
    ] as const) {
      const files = generateProject(state, {}, cache);
      expect(entrances(files)).toBe(want);
      expect(files).toEqual(generateProject(state));
    }
  });
});
