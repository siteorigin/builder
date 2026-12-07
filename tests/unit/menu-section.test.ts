/** Foundation's Menu / price list (#2283), as everything that reads a page's words without running its code reads it. */
import { describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import { emptySections, headingOutline } from '@generator/checks';
import { buildSearchIndex } from '@generator/search';

const ITEMS = [
  { id: 'a', category: 'Starters', name: 'Soup', price: '$9', description: 'With bread', tags: 'Vegan, GF' },
  { id: 'b', category: 'Mains', name: 'Pie', price: '$18', description: '', tags: '' },
  { id: 'c', category: 'starters', name: 'Olives', price: '', description: '', tags: '' },
  { id: 'd', category: '', name: 'Gift card', price: '$50', description: '', tags: '' }
];

function withMenu(props: Record<string, unknown> = {}) {
  const started = createStarterState('blank', 'Test Café', false);
  const owner = { kind: 'page' as const, id: started.site.homePageId };
  const r = applyOperations(started, [
    { type: 'site.update', llmsFull: true, markdownMirrors: true, url: 'https://cafe.test' } as unknown as EditOperation,
    {
      type: 'node.insert',
      owner,
      componentId: 'pricing.menu',
      props: { eyebrow: '', heading: 'Our menu', lead: '', items: ITEMS, note: 'Ask about allergies', ...props }
    } as EditOperation
  ]);
  const home = r.state.pages[r.state.site.homePageId];
  return { state: r.state, owner, node: home.nodes[home.rootIds.at(-1)!] as InstanceNode };
}
const hide = (s: ProjectState, owner: ReturnType<typeof withMenu>['owner'], nodeId: string, partId: string) =>
  applyOperations(s, [{ type: 'node.setStyle', owner, nodeId, partId, scope: 'base', property: 'hidden', value: true } as EditOperation])
    .state;
const markdown = (s: ProjectState) => generateProject(s).get('static/index.html.md')!;

describe('the Menu / price list outside its code (#2283)', () => {
  it('is written in the Markdown copy as its categories, each a heading over its items', () => {
    const md = markdown(withMenu().state);
    expect(md).toContain('Our menu');
    expect(md).toContain('- **Gift card** — $50');
    const depth = (words: string) => new RegExp(`(#+) ${words}\\n`).exec(md)![1].length;
    expect(depth('Starters')).toBe(depth('Our menu') + 1);
    expect(md).toMatch(
      /\n#+ Starters\n\n- \*\*Soup\*\* — \$9 With bread \(Vegan, GF\)\n- \*\*Olives\*\*\n\n#+ Mains\n\n- \*\*Pie\*\* — \$18\n\nAsk about allergies/
    );
    expect(md.indexOf('Gift card')).toBeLessThan(md.indexOf('Starters'));
  });

  it('keeps an introduction, and words that look like Markdown literal', () => {
    const { state, owner, node } = withMenu({
      eyebrow: 'Eat',
      lead: 'All day',
      items: [{ ...ITEMS[0], price: '', description: '# Nut warning' }]
    });
    // With its name hidden, the description starts the item's line.
    const md = markdown(hide(state, owner, node.id, 'name'));
    expect(md).toMatch(/Eat\n\n#+ Our menu\n\nAll day/);
    expect(md).toContain('- \\# Nut warning (Vegan, GF)');
  });

  const searched = (s: ProjectState) =>
    buildSearchIndex(s)
      .find((e) => e.route === '/')!
      .text.split('\n');

  it('gives the site’s search every word it shows, in the order the page shows them', () => {
    expect(searched(withMenu().state)).toEqual([
      'Our menu',
      'Gift card',
      '$50',
      'Starters',
      'Soup',
      '$9',
      'With bread',
      'Vegan',
      'GF',
      'Olives',
      'Mains',
      'Pie',
      '$18',
      'Ask about allergies'
    ]);
  });

  it('keeps what its placement hides out of the search, and counts a list of nothing shown as empty', () => {
    const { state, owner, node } = withMenu();
    expect(searched(hide(state, owner, node.id, 'price'))).not.toContain('$9');
    for (const words of ['Soup', 'With bread']) expect(searched(hide(state, owner, node.id, 'item')), words).not.toContain(words);
    // Hidden on a phone with its item and on the other sizes by itself, a price shows at none.
    const split = applyOperations(
      state,
      [
        ['item', 'phone'],
        ['price', 'tablet'],
        ['price', 'desktop']
      ].map(
        ([partId, scope]) =>
          ({ type: 'node.setStyle', owner, nodeId: node.id, partId, scope, property: 'hidden', value: true }) as EditOperation
      )
    ).state;
    expect(searched(split)).not.toContain('$9');
    expect(markdown(split)).not.toContain('$9');
    expect(searched(split)).toContain('Soup');
    const empty = (s: ProjectState) => emptySections(s, s.pages[owner.id]).length;
    expect(empty(state)).toBe(0);
    expect(empty(hide(state, owner, node.id, 'item'))).toBe(1);
    // A row with no words, which only a collection can give it: an item's name is required.
    node.props.items = [{ id: 'a', category: 'Mains', name: ' ', price: '', description: '', tags: ',' }];
    expect(empty(state)).toBe(1);
  });

  it('lists its heading and its categories in the page’s outline, one level below it', () => {
    const { state, owner, node } = withMenu({ headingLevel: 'h3' });
    const own = headingOutline(state, owner.id).filter((h) => h.nodeId === node.id);
    expect(own.map((h) => [h.level, h.text])).toEqual([
      [3, 'Our menu'],
      [4, 'Starters'],
      [4, 'Mains']
    ]);
    expect(own[0]).toMatchObject({ partId: 'heading', levelSource: { kind: 'prop', prop: 'headingLevel' } });
    expect(own[1]).toMatchObject({ partId: 'category', levelFromSection: true });
  });

  it('leaves out the parts its placement hides at every size', () => {
    const { state, owner, node } = withMenu();
    const priced = hide(state, owner, node.id, 'price');
    expect(markdown(priced)).not.toContain('$18');
    expect(markdown(priced)).toContain('**Pie**');
    const uncategorised = hide(state, owner, node.id, 'category');
    expect(
      headingOutline(uncategorised, owner.id)
        .filter((h) => h.nodeId === node.id)
        .map((h) => h.text)
    ).toEqual(['Our menu']);
  });
});
