/**
 * Checks, find and replace and sample review read every table a component shows in full, by its `published` mark
 * (issue #3449), never by Data table's name: a project's own code with a marked `prices` table gets the same cell
 * findings, Find sources and sample warning as Data table, and an unmarked table gets none of them.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, GraphNode, InstanceNode, OwnerRef, ProjectState, PropSchema, TableValue } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { validateState } from '@engine/validate';
import { samplePlace } from '@engine/sample-content';
import { contentFields, contentTarget, findContent, planReplace } from '../../src/renderer/src/lib/find-content';
import { guestMatches } from '../../src/renderer/src/lib/find-guest';

const PRICES = (about: string, page = about): TableValue => ({
  columns: [
    { id: 'col_item', label: 'Item' },
    { id: 'col_price', label: 'Price' }
  ],
  rows: [
    { id: 'row_1', cells: { col_item: [{ text: 'Haircut', link: { type: 'page', target: page, anchor: 'rates' } }], col_price: [{ text: '$40' }] } },
    { id: 'row_2', cells: { col_item: [{ text: 'Colour' }], col_price: [{ text: '$90', link: { type: 'page', target: about } }] } }
  ]
});

const prices = (published: boolean, value: TableValue, sample = false): PropSchema => ({ type: 'table', label: 'Prices', default: value, ...(published ? { published: true as const } : {}), ...(sample ? { sampleDefault: true } : {}) });

function def(s: ProjectState, id: string, kind: 'code' | 'managed', properties: Record<string, PropSchema>, nodes: GraphNode[] = []): ComponentDefinition {
  const d: ComponentDefinition = {
    schemaVersion: 1,
    id,
    componentId: id,
    contractVersion: 1,
    kind,
    owner: 'project',
    name: id,
    description: '',
    category: 'content',
    tags: [],
    properties,
    parts: kind === 'managed' ? {} : { root: { nodeId: 'root', label: 'Root' } },
    ...(kind === 'code' ? { source: '<table></table>' } : { tree: { rootIds: [nodes[0].id], nodes: Object.fromEntries(nodes.map((n) => [n.id, n])) } })
  };
  s.components[id] = d;
  return d;
}

const inst = (id: string, definitionId: string, props: Record<string, unknown> = {}): InstanceNode => ({ id, kind: 'instance', definitionId, props });

/** A business starter whose Home holds only `nodes`, and its About page, which has no section `rates`. */
function home(nodes: GraphNode[]): { s: ProjectState; owner: OwnerRef; about: string } {
  const s = createStarterState('business', 'Tables', false);
  const page = s.pages[s.site.homePageId];
  page.nodes = Object.fromEntries(nodes.map((n) => [n.id, n]));
  page.rootIds = nodes.map((n) => n.id);
  const about = s.site.pageOrder.find((id) => s.pages[id].route === '/about/')!;
  return { s, owner: { kind: 'page', id: page.id }, about };
}

const sectionMissing = (s: ProjectState) => validateState(s).filter((d) => d.code === 'LINK_SECTION_MISSING');
const tableSamples = (s: ProjectState) => validateState(s).filter((d) => d.code === 'SAMPLE_DEFAULT' && (samplePlace(d) as { prop?: string } | null)?.prop === 'prices');
const tableFields = (s: ProjectState, nodeId: string) => contentFields(s).filter((f) => f.nodeId === nodeId && (f.source?.kind === 'tableCell' || f.source?.kind === 'tableColumn'));

describe('a project’s own code component with a marked table', () => {
  function withPrices(published: boolean, sample = false) {
    const { s, owner, about } = home([inst('n_prices', 'c_prices')]);
    def(s, 'c_prices', 'code', { prices: prices(published, PRICES(about), sample) });
    return { s, owner, about };
  }

  it('reports a cell’s link to a section its page lacks, and an unmarked table’s not', () => {
    const marked = sectionMissing(withPrices(true).s);
    expect(marked).toHaveLength(1);
    expect(marked[0]).toMatchObject({ nodeId: 'n_prices' });
    expect(marked[0].message).toContain('“Haircut” link in the text');
    expect(marked[0].message).toContain('#rates');
    expect(sectionMissing(withPrices(false).s)).toEqual([]);
  });

  it('lists its column names and cells as table sources in Find, editable by their IDs, and an unmarked table’s none', () => {
    const { s, owner } = withPrices(true);
    const fields = tableFields(s, 'n_prices');
    expect(fields.map((f) => (f.source?.kind === 'tableCell' ? [f.source.prop, f.source.rowId, f.source.columnId] : [f.source?.kind === 'tableColumn' ? f.source.prop : '', f.source?.kind === 'tableColumn' ? f.source.columnId : '']))).toEqual([
      ['prices', 'col_item'],
      ['prices', 'col_price'],
      ['prices', 'row_1', 'col_item'],
      ['prices', 'row_1', 'col_price'],
      ['prices', 'row_2', 'col_item'],
      ['prices', 'row_2', 'col_price']
    ]);
    expect(fields.some((f) => f.custom)).toBe(false);
    const [m] = findContent(s, 'Colour').filter((x) => x.field.nodeId === 'n_prices');
    expect(contentTarget(s, m.field, owner.id)?.table).toEqual({ prop: 'prices', rowId: 'row_2', columnId: 'col_item' });
    const plan = planReplace(s, [m], 'Color');
    expect(plan.error).toBeUndefined();
    expect(plan.operations).toEqual([expect.objectContaining({ type: 'instance.editTable', nodeId: 'n_prices', prop: 'prices', action: 'setCell', rowId: 'row_2', columnId: 'col_item' })]);
    // A Copy Editor finds the cell too, held to the host as every table edit is.
    expect(guestMatches(s, [m], 'copy-editor', null)).toEqual([expect.objectContaining({ hostOnly: true })]);
    expect(tableFields(withPrices(false).s, 'n_prices')).toEqual([]);
  });

  it('warns while it holds the sample rows its design starts with, and an unmarked table never', () => {
    const { s } = withPrices(true, true);
    const found = tableSamples(s);
    expect(found).toHaveLength(1);
    expect(found[0].message).toMatch(/still holds the sample rows and columns its design starts with/);
    const changed = structuredClone(s);
    (changed.pages[changed.site.homePageId].nodes.n_prices as InstanceNode).props.prices = { ...PRICES(''), rows: [{ id: 'row_1', cells: { col_item: [{ text: 'Shave' }], col_price: [{ text: '$20' }] } }] };
    expect(tableSamples(changed)).toEqual([]);
    expect(tableSamples(withPrices(false, true).s)).toEqual([]);
  });

  it('leaves an unmarked table’s broken cell link to the project’s integrity check', () => {
    const { s, about } = home([inst('n_prices', 'c_prices', {})]);
    def(s, 'c_prices', 'code', { prices: prices(false, PRICES(about, 'pg_gone')) });
    expect(validateState(s).filter((d) => d.code === 'LINK_BROKEN').length).toBeGreaterThan(0);
    // A default no placement keeps is checked as the component's own.
    s.pages[s.site.homePageId].nodes = {};
    s.pages[s.site.homePageId].rootIds = [];
    expect(validateState(s).filter((d) => d.code === 'LINK_BROKEN' && d.owner?.kind === 'component' && d.owner.id === 'c_prices')).toHaveLength(1);
  });
});

describe('a marked table a design hands on', () => {
  /** A design whose `schedule` is drawn by a marked code component placed inside it, `twice` by two of them. */
  function handed(twice = false) {
    const { s, owner, about } = home([inst('n_outer', 'm_outer', { schedule: PRICES('') })]);
    (s.pages[s.site.homePageId].nodes.n_outer as InstanceNode).props.schedule = PRICES(about);
    def(s, 'c_prices', 'code', { prices: prices(true, PRICES(about)) });
    def(s, 'm_outer', 'managed', { schedule: { ...prices(false, PRICES(about), true), label: 'Schedule' } }, [{ id: 'o_root', kind: 'element', tag: 'section', children: twice ? ['o_table', 'o_again'] : ['o_table'] }, inst('o_table', 'c_prices', { prices: { $prop: 'schedule' } }), inst('o_again', 'c_prices', { prices: { $prop: 'schedule' } })]);
    return { s, owner };
  }

  it.each([false, true])('is reported once, on the placement’s own property, and opens the right cell (drawn twice: %s)', (twice) => {
    const { s, owner } = handed(twice);
    const found = sectionMissing(s);
    expect(found).toHaveLength(1);
    expect(found[0].nodeId).toBe('n_outer');
    const cells = tableFields(s, 'n_outer').filter((f) => f.source?.kind === 'tableCell');
    expect(cells).toHaveLength(4);
    const [m] = findContent(s, '$90').filter((x) => x.field.nodeId === 'n_outer');
    expect(contentTarget(s, m.field, owner.id)?.table).toEqual({ prop: 'schedule', rowId: 'row_2', columnId: 'col_price' });
    const samples = validateState(s).filter((d) => d.code === 'SAMPLE_DEFAULT' && (samplePlace(d) as { prop?: string } | null)?.prop === 'schedule');
    expect(samples).toHaveLength(1);
    expect(samples[0].nodeId).toBe('n_outer');
  });
});
