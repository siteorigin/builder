/**
 * The shared footer's column headings (#4941): a heading for a column of links no link is in shows nowhere, so its
 * field stays out of the footer's Content until a link is moved to that column.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { footerColumnHiddenProps, footerGroups } from '@shared/footer-columns';
import { contentHiddenProps } from '@shared/hidden-fields';
import { footerColumnHeadings } from '@generator/checks';

const LATER = ['links2Heading', 'links3Heading', 'links4Heading'];

/** The shared footer's placement. */
function footerOf(s: ProjectState): InstanceNode {
  const tree = s.site.shell.footer;
  const node = tree.rootIds
    .map((id) => tree.nodes[id])
    .find((n) => n?.kind === 'instance' && s.components[n.definitionId].componentId === 'shell.footer');
  return node as InstanceNode;
}

const owner = { kind: 'shell', id: 'footer' } as const;
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;

/** The footer's links, each with its Column set from `columns` in order (an item left out keeps its own). */
function placeIn(s: ProjectState, columns: Array<string | undefined>): ProjectState {
  const footer = footerOf(s);
  const def = s.components[footer.definitionId];
  const links = (footer.props.links ?? def.properties.links.default) as Array<Record<string, unknown>>;
  const value = links.map((item, i) => (columns[i] === undefined ? item : { ...item, column: columns[i] }));
  return apply(s, [{ type: 'instance.setProp', owner, nodeId: footer.id, prop: 'links', value }]);
}

/** What the footer's Content leaves out, as the Inspector and the field locator read it. */
function hidden(s: ProjectState): string[] {
  const footer = footerOf(s);
  return contentHiddenProps(s, s.components[footer.definitionId], footer.props, footer.variants, footer.listSources);
}

describe('the shared footer’s column headings (#4941)', () => {
  it('leaves out the Business starter’s headings for columns 2 to 4, which no link is in', () => {
    const s = createStarterState('business', 'Test Studio', false);
    const links = footerOf(s).props.links as unknown[];
    expect(links.length).toBeGreaterThan(0);
    expect(hidden(s)).toEqual(expect.arrayContaining(LATER));
    expect(hidden(s)).not.toContain('linksHeading');
    expect(hidden(s)).not.toContain('contactHeading');
  });

  it('shows a column’s heading once a link is moved to that column, and only that one', () => {
    const s = placeIn(createStarterState('business', 'Test Studio', false), [undefined, '3']);
    expect(hidden(s)).toContain('links2Heading');
    expect(hidden(s)).not.toContain('links3Heading');
    expect(hidden(s)).toContain('links4Heading');
    expect(hidden(s)).not.toContain('linksHeading');
  });

  it('keeps the first column’s heading with every link moved elsewhere, since a new link goes there', () => {
    const s = createStarterState('business', 'Test Studio', false);
    const count = (footerOf(s).props.links as unknown[]).length;
    const moved = placeIn(
      s,
      Array.from({ length: count }, () => '2')
    );
    expect(hidden(moved)).not.toContain('linksHeading');
    expect(hidden(moved)).not.toContain('links2Heading');
  });

  it('counts a link naming no column, or one the footer does not have, as in the first', () => {
    // The edit pipeline refuses a column the footer does not have, but a stored value can still hold one.
    const s = createStarterState('business', 'Test Studio', false);
    const footer = footerOf(s);
    const def = s.components[footer.definitionId];
    const links = [{ id: 'a' }, { id: 'b', column: '9' }, { id: 'c', column: null }];
    expect(footerColumnHiddenProps(def, { ...footer.props, links })).toEqual(LATER);
  });

  it('keeps the headings of columns with links in the One row layout, where Find and replace still lists them', () => {
    const s = placeIn(createStarterState('business', 'Test Studio', false), ['2', '3', '4']);
    expect(hidden(s).filter((k) => LATER.includes(k))).toEqual([]);
    const oneRow = apply(s, [{ type: 'instance.setVariant', owner, nodeId: footerOf(s).id, axis: 'layout', variant: 'minimal' }]);
    expect(footerOf(oneRow).variants?.layout).toBe('minimal');
    expect(hidden(oneRow).filter((k) => LATER.includes(k))).toEqual([]);
    const props = footerOf(oneRow).props;
    expect(footerColumnHeadings(props.links)).toEqual(expect.arrayContaining(LATER));
  });

  it('hides exactly the later headings the content checks find no links under', () => {
    const base = createStarterState('business', 'Test Studio', false);
    for (const columns of [[], ['2'], ['4'], ['3', '2'], ['1', '4', '2'], ['2', '3', '4']]) {
      const s = placeIn(base, columns);
      const shown = footerColumnHeadings(footerOf(s).props.links) as string[];
      expect(hidden(s).filter((k) => LATER.includes(k))).toEqual(LATER.filter((k) => !shown.includes(k)));
    }
  });

  it('keeps every heading while the links or a link’s Column are bound to data, or the links fill from a collection', () => {
    const s = createStarterState('business', 'Test Studio', false);
    const footer = footerOf(s);
    const def = s.components[footer.definitionId];
    const binding = { $prop: 'links' };
    expect(footerColumnHiddenProps(def, { ...footer.props, links: binding })).toEqual([]);
    expect(footerColumnHiddenProps(def, { ...footer.props, links: [{ id: 'a', column: { $prop: 'col' } }] })).toEqual([]);
    expect(footerColumnHiddenProps(def, { ...footer.props, links: [{ id: 'a', column: { $state: 'col' } }] })).toEqual([]);
    expect(footerColumnHiddenProps(def, footer.props, { links: {} as NonNullable<InstanceNode['listSources']>[string] })).toEqual([]);
  });

  it('leaves a footer copy made unique alone, whose own code decides what its headings do', () => {
    const s = createStarterState('business', 'Test Studio', false);
    const footer = footerOf(s);
    const def = s.components[footer.definitionId];
    const copy = { ...def, source: `${(def as { source?: string }).source ?? ''}\n<!-- edited -->` };
    expect(footerColumnHiddenProps(copy, footer.props)).toEqual([]);
  });
});

describe('the groups the shared footer shows (#6435)', () => {
  const starter = () => createStarterState('business', 'Test Studio', false);
  const set = (s: ProjectState, prop: string, value: string) =>
    apply(s, [{ type: 'instance.setProp', owner, nodeId: footerOf(s).id, prop, value }]);
  const groups = (s: ProjectState, change: Partial<InstanceNode> = {}, def = s.components[footerOf(s).definitionId]) =>
    footerGroups(def, { ...footerOf(s), ...change });

  it('lists each column that has links by its heading, or by its number without one', () => {
    let s = set(set(placeIn(starter(), ['1', '3', '2']), 'linksHeading', 'Employers'), 'links2Heading', 'Candidates');
    expect(groups(s)).toEqual([
      { value: '1', name: 'Employers' },
      { value: '2', name: 'Candidates' },
      { value: '3', name: 'Column 3' }
    ]);
    s = set(s, 'links3Heading', ' employers ');
    expect(groups(s).map((g) => g.name)).toEqual(['Employers (Column 1)', 'Candidates', 'employers (Column 3)']);
    s = set(set(s, 'links3Heading', ''), 'linksHeading', 'Column 3');
    expect(groups(s).map((g) => g.name)).toEqual(['Column 3 (Column 1)', 'Candidates', 'Column 3']);
  });

  it('counts a link with no column of its own in the first, and leaves out a heading whose column has no links', () => {
    const s = set(placeIn(starter(), ['1', '1', '1']), 'links2Heading', 'Candidates');
    expect(groups(s).map((g) => g.value)).toEqual(['1']);
    const links = [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B', column: '9' },
      { id: 'c', label: 'C', column: '2' }
    ];
    expect(groups(s, { props: { ...footerOf(s).props, links } }).map((g) => g.value)).toEqual(['1', '2']);
    expect(groups(s, { props: { ...footerOf(s).props, links: [] } })).toEqual([]);
    // A Column bound to data leaves what shows unknown until the footer renders.
    const bound = [...links, { id: 'd', label: 'D', column: { $prop: 'x' } }];
    expect(groups(s, { props: { ...footerOf(s).props, links: bound } })).toEqual([]);
  });

  it('has no groups where the layout shows one row, by its own option or the theme’s rules', () => {
    const s = placeIn(starter(), ['1', '2']);
    expect(groups(s)).toHaveLength(2);
    expect(groups(s, { variants: { layout: 'minimal' } })).toEqual([]);
    const def = structuredClone(s.components[footerOf(s).definitionId]);
    def.variantAxes!.layout.default = 'minimal';
    expect(groups(s, { variants: {} }, def)).toEqual([]);
    def.variantAxes!.layout.default = 'default';
    // One heading hidden is that field's own rule; every later one hidden is a layout without groups.
    const rules = [{ effect: 'show' as const, when: { axis: 'layout', equals: 'minimal' } }];
    def.properties.links2Heading.rules = rules;
    expect(groups(s, {}, def)).toHaveLength(2);
    for (const key of LATER) def.properties[key].rules = rules;
    expect(groups(s, {}, def)).toEqual([]);
  });

  it('has no groups when the footer’s links have no Column', () => {
    const s = starter();
    const def = structuredClone(s.components[footerOf(s).definitionId]);
    if (def.properties.links.type === 'list') delete def.properties.links.fields.column;
    expect(groups(s, {}, def)).toEqual([]);
  });
});
