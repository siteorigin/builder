/**
 * Foundation's Gallery settling its images in (#3502): its Image entrance property, set like any other from the
 * Inspector and by the AI, gives each picture the settle-in entrance (#3493), staggered across one placement's
 * pictures. The site's entrances turn on only while a placement chooses it: the gate in the Gallery's markup is read
 * per placement, so a site whose Galleries all leave it off is generated without entrances.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { GenerationCache } from '@generator/cache';
import { RUNTIME_DIR, STYLES_DIR, generateProject } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { APPEAR_FILE, usesAppear } from '@generator/appear';
import { IMAGE_SVELTE } from '@generator/runtime-files';
import { staticHtmlVerdict } from '@generator/static-pages';
import { componentDetail } from '@agent/context';
import { withoutThemeMotion } from './fixtures/packs';

// What these tests check stands apart from the motion style Foundation gives a site without its own (#3510).
withoutThemeMotion();

const runtime = `${RUNTIME_DIR}/${APPEAR_FILE}`;
const imageFile = `${RUNTIME_DIR}/Image.svelte`;
const owner = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const GATE = "data-appear={imageEntrance === 'settle' ? 'settle' : undefined}";

/** The business starter, whose Home places Foundation's Gallery with three pictures, and that placement. */
function business() {
  const s = createStarterState('business', 'Settle Studio', false);
  const home = s.pages[s.site.homePageId];
  const gallery = home.rootIds
    .map((id) => home.nodes[id] as InstanceNode)
    .find((n) => s.components[n.definitionId]?.componentId === 'media.gallery')!;
  return { s, gallery, def: s.components[gallery.definitionId] };
}
const settle = (s: ProjectState, nodeId: string, value: unknown = 'settle'): ProjectState =>
  apply(s, [{ type: 'instance.setProp', owner: owner(s), nodeId, prop: 'imageEntrance', value }]);

/** Whether the generated site has its entrances: the observer, its start in the layout, its rules and the framing image helper. */
function entrances(files: Map<string, string>): boolean {
  const on = files.has(runtime);
  expect(files.get('src/routes/+layout.svelte')!.includes('observeAppear')).toBe(on);
  expect(files.get(`${STYLES_DIR}/site.css`)!.includes('so-appear-settle')).toBe(on);
  expect(files.get(imageFile) === IMAGE_SVELTE).toBe(!on);
  return on;
}

describe("Foundation's Gallery image entrance", () => {
  it('offers the Image entrance as a property, None by default, which the AI reads with the component', () => {
    const { def } = business();
    expect(def.properties.imageEntrance).toMatchObject({
      type: 'enum',
      default: 'none',
      options: [
        { value: 'none', label: 'None' },
        { value: 'settle', label: 'Settle in' }
      ]
    });
    const detail = componentDetail(def) as { description?: string; properties: Record<string, unknown> };
    expect(detail.properties.imageEntrance).toMatchObject({ type: 'enum', options: ['none', 'settle'] });
    expect(detail.description).toMatch(/settle in as they scroll into view/);
    expect(def.source).toContain(GATE);
  });

  it('leaves a site whose Gallery keeps it off without entrances', () => {
    const { s, def } = business();
    expect(usesAppear(s)).toBe(false);
    for (const instrument of [false, true]) {
      const files = generateProject(s, { instrument });
      expect(entrances(files)).toBe(false);
      // The gate is there, dormant: it passes nothing while the property says none.
      expect(files.get(defFile(def))).toContain(GATE);
    }
    const { s: none, gallery } = business();
    expect(usesAppear(settle(none, gallery.id, 'none'))).toBe(false);
  });

  it('turns the site’s entrances on for a placement that chooses Settle in, from the Inspector and the AI alike', () => {
    const { s, gallery } = business();
    const on = settle(s, gallery.id);
    expect((on.pages[on.site.homePageId].nodes[gallery.id] as InstanceNode).props.imageEntrance).toBe('settle');
    expect(usesAppear(on)).toBe(true);
    for (const instrument of [false, true]) expect(entrances(generateProject(on, { instrument }))).toBe(true);
    // Settling images keep their page's scripts, as the Gallery's image viewer already does.
    expect(staticHtmlVerdict(on, on.site.homePageId)).toMatchObject({ static: false });
  });

  it('reads each placement’s own choice: one left off never hides another that settles', () => {
    const { s, gallery } = business();
    const copy: InstanceNode = { ...structuredClone(gallery), id: 'n_second_gallery' };
    const home = s.pages[s.site.homePageId];
    home.nodes[copy.id] = copy;
    home.rootIds.push(copy.id);
    expect(usesAppear(s)).toBe(false);
    // The later placement settles; the earlier, read first, stays off.
    expect(usesAppear(settle(s, copy.id))).toBe(true);
    expect(usesAppear(settle(s, gallery.id))).toBe(true);
  });

  it('counts a choice bound to something else, which may be Settle in on some page', () => {
    const { s, gallery } = business();
    (s.pages[s.site.homePageId].nodes[gallery.id] as InstanceNode).props.imageEntrance = { $prop: 'entrance' };
    expect(usesAppear(s)).toBe(true);
  });

  it('treats a gate on a name the component does not declare as an entrance its markup always shows', () => {
    const { s, def } = business();
    const edited: ComponentDefinition = {
      ...def,
      source: def.source!.replace(GATE, "data-appear={look === 'settle' ? 'settle' : undefined}")
    };
    s.components[def.id] = edited;
    expect(usesAppear(s)).toBe(true);
  });

  it('counts a gate in code another component’s code places, whose props nothing here reads', () => {
    const { s, def, gallery } = business();
    const outer: ComponentDefinition = {
      ...def,
      id: 'cmp_outer',
      componentId: 'project.outer',
      properties: {},
      source: '<script>import G from "./g.svelte";</script>\n<G />',
      dependencies: [def.id]
    };
    s.components[outer.id] = outer;
    const home = s.pages[s.site.homePageId];
    home.rootIds = home.rootIds.filter((id) => id !== gallery.id);
    delete home.nodes[gallery.id];
    expect(usesAppear(s)).toBe(false);
    home.nodes.n_outer = { id: 'n_outer', kind: 'instance', definitionId: outer.id, props: {} } as InstanceNode;
    home.rootIds.push('n_outer');
    expect(usesAppear(s)).toBe(true);
    // Code whose dependency has no gate of its own turns nothing on.
    s.components[def.id] = { ...def, source: def.source!.replace(GATE, '') };
    expect(usesAppear(s)).toBe(false);
  });

  it('counts code that passes settle to what it places, recorded as a dependency or not', () => {
    const { s, def } = business();
    const outer: ComponentDefinition = {
      ...def,
      id: 'cmp_outer',
      componentId: 'project.outer',
      properties: {},
      source: '<script>import G from "./g.svelte";</script>\n<G imageEntrance="settle" />',
      dependencies: undefined
    };
    s.components[outer.id] = outer;
    const home = s.pages[s.site.homePageId];
    home.nodes.n_outer = { id: 'n_outer', kind: 'instance', definitionId: outer.id, props: {} } as InstanceNode;
    home.rootIds.push('n_outer');
    expect(usesAppear(s)).toBe(true);
    // Only comparing with it passes nothing.
    s.components[outer.id] = {
      ...outer,
      source: "<script>let { look = 'none' } = $props();</script>\n<p>{look === 'settle' ? 'yes' : 'no'}</p>"
    };
    expect(usesAppear(s)).toBe(false);
  });

  it('reads an empty placement value as the property’s default, as the page passes it', () => {
    const { s, def, gallery } = business();
    s.components[def.id] = {
      ...def,
      properties: { ...def.properties, imageEntrance: { ...def.properties.imageEntrance, default: 'settle' } as never }
    };
    const props = (s.pages[s.site.homePageId].nodes[gallery.id] as InstanceNode).props;
    // Placed with the default it had, none.
    expect(usesAppear(s)).toBe(false);
    delete props.imageEntrance;
    expect(usesAppear(s)).toBe(true);
    (s.pages[s.site.homePageId].nodes[gallery.id] as InstanceNode).props.imageEntrance = null;
    expect(usesAppear(s)).toBe(true);
    (s.pages[s.site.homePageId].nodes[gallery.id] as InstanceNode).props.imageEntrance = 'none';
    expect(usesAppear(s)).toBe(false);
  });

  it('turns the entrances on and off again across cached runs as the placement’s choice changes', () => {
    const cache = new GenerationCache();
    const { s, gallery } = business();
    const on = settle(s, gallery.id);
    const off = settle(on, gallery.id, 'none');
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
