/** Foundation's Schedule (#4206), as everything that reads a page's words without running its code reads it. */
import { describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import { codePartsHidden, emptySections, headingOutline } from '@generator/checks';
import { buildSearchIndex } from '@generator/search';
import { codePartAncestors } from '@shared/code-part-nesting';

/** A late programme an author has reordered: an undated item, then Saturday again after Sunday. */
const ITEMS = [
  { id: 'a', day: 'Saturday', time: '23:30', title: 'Last set', details: 'Bring a coat', place: 'Garden' },
  { id: 'b', day: 'Sunday', time: '00:15', title: 'Silent disco', details: '', place: '' },
  { id: 'c', day: '', time: 'After the talk', title: 'Questions', details: '', place: 'Bar' },
  { id: 'd', day: ' saturday ', time: '23:45', title: 'Encore', details: '', place: '' }
];

function withSchedule(props: Record<string, unknown> = {}) {
  const started = createStarterState('blank', 'Test Venue', false);
  const owner = { kind: 'page' as const, id: started.site.homePageId };
  const r = applyOperations(started, [
    { type: 'site.update', llmsFull: true, markdownMirrors: true, url: 'https://venue.test' } as unknown as EditOperation,
    {
      type: 'node.insert',
      owner,
      componentId: 'content.schedule',
      props: { eyebrow: 'Programme', heading: 'Late programme', lead: 'All in the garden', items: ITEMS, ...props }
    } as EditOperation
  ]);
  const home = r.state.pages[r.state.site.homePageId];
  return { state: r.state, owner, node: home.nodes[home.rootIds.at(-1)!] as InstanceNode };
}
const hide = (s: ProjectState, owner: ReturnType<typeof withSchedule>['owner'], nodeId: string, partId: string) =>
  applyOperations(s, [{ type: 'node.setStyle', owner, nodeId, partId, scope: 'base', property: 'hidden', value: true } as EditOperation])
    .state;
const markdown = (s: ProjectState) => generateProject(s).get('static/index.html.md')!;
const searched = (s: ProjectState) =>
  buildSearchIndex(s)
    .find((e) => e.route === '/')!
    .text.split('\n');

describe('the Schedule outside its code (#4206)', () => {
  it('is written in the Markdown copy in the author’s order, a heading over each run of the same day, each time first', () => {
    const md = markdown(withSchedule().state);
    const depth = (words: string) => new RegExp(`(#+) ${words}\\n`).exec(md)![1].length;
    expect(depth('Sunday')).toBe(depth('Late programme') + 1);
    expect(md).toMatch(/Programme\n\n#+ Late programme\n\nAll in the garden\n\n#+ Saturday\n/);
    expect(md).toMatch(
      /\n#+ Saturday\n\n- \*\*23:30\*\* — Last set Bring a coat \(Garden\)\n\n#+ Sunday\n\n- \*\*00:15\*\* — Silent disco\n\n- \*\*After the talk\*\* — Questions \(Bar\)\n\n#+ saturday\n\n- \*\*23:45\*\* — Encore/
    );
  });

  it('gives the site’s search every word it shows, in the order the page shows them', () => {
    expect(searched(withSchedule().state)).toEqual([
      'Programme',
      'Late programme',
      'All in the garden',
      'Saturday',
      '23:30',
      'Last set',
      'Bring a coat',
      'Garden',
      'Sunday',
      '00:15',
      'Silent disco',
      'After the talk',
      'Questions',
      'Bar',
      'saturday',
      '23:45',
      'Encore'
    ]);
  });

  it('writes its button only where it goes somewhere', () => {
    expect(searched(withSchedule({ actionLabel: 'Get tickets' }).state)).not.toContain('Get tickets');
    expect(markdown(withSchedule({ actionLabel: 'Get tickets' }).state)).not.toContain('Get tickets');
    const {
      state: linked,
      owner,
      node
    } = withSchedule({
      actionLabel: 'Get tickets',
      actionLink: { type: 'url', target: 'https://tickets.test/' }
    });
    expect(searched(linked).at(-1)).toBe('Get tickets');
    expect(markdown(linked)).toContain('[Get tickets](https://tickets.test/)');
    // Hidden by its placement at every size, it is left out; hidden on a phone alone, larger screens still show it.
    const hidden = hide(linked, owner, node.id, 'action');
    expect(searched(hidden)).not.toContain('Get tickets');
    expect(markdown(hidden)).not.toContain('Get tickets');
    const phoneOnly = applyOperations(linked, [
      { type: 'node.setStyle', owner, nodeId: node.id, partId: 'action', scope: 'phone', property: 'hidden', value: true } as EditOperation
    ]).state;
    expect(searched(phoneOnly)).toContain('Get tickets');
    expect(markdown(phoneOnly)).toContain('[Get tickets](https://tickets.test/)');
  });

  it('lists its heading and each run’s day in the page’s outline, one level below it', () => {
    const { state, owner, node } = withSchedule({ headingLevel: 'h3' });
    const own = headingOutline(state, owner.id).filter((h) => h.nodeId === node.id);
    expect(own.map((h) => [h.level, h.text])).toEqual([
      [3, 'Late programme'],
      [4, 'Saturday'],
      [4, 'Sunday'],
      [4, 'saturday']
    ]);
    expect(own[0]).toMatchObject({ partId: 'heading', levelSource: { kind: 'prop', prop: 'headingLevel' } });
    expect(own[1]).toMatchObject({ partId: 'day', levelFromSection: true });
  });

  it('leaves out the parts its placement hides at every size, and counts a list of nothing shown as empty', () => {
    const { state, owner, node } = withSchedule();
    const untimed = hide(state, owner, node.id, 'time');
    expect(searched(untimed)).not.toContain('23:30');
    expect(markdown(untimed)).toContain('- Last set Bring a coat (Garden)');
    const untitled = hide(state, owner, node.id, 'title');
    expect(searched(untitled)).not.toContain('Last set');
    expect(markdown(untitled)).toContain('- **23:30** Bring a coat (Garden)');
    const undated = hide(state, owner, node.id, 'day');
    expect(
      headingOutline(undated, owner.id)
        .filter((h) => h.nodeId === node.id)
        .map((h) => h.text)
    ).toEqual(['Late programme']);
    const empty = (s: ProjectState) => emptySections(s, s.pages[owner.id]).length;
    expect(empty(state)).toBe(0);
    expect(empty(hide(state, owner, node.id, 'item'))).toBe(1);
    node.props.items = [{ id: 'a', day: 'Saturday', time: ' ', title: '', details: '', place: '' }];
    expect(empty(state)).toBe(1);
  });

  it('counts what a hidden wrapper part holds as hidden, though the parts inside it are not hidden themselves', () => {
    const { state, node } = withSchedule();
    // A release whose markup wraps the intro and the days in parts of their own (as the Markdown readers ask, by part).
    const def = structuredClone(state.components[node.definitionId]);
    def.parts = { ...def.parts, container: { nodeId: 'container', label: 'Container' }, intro: { nodeId: 'intro', label: 'Intro' } };
    def.source = def
      .source!.replace('<div class="schedule__inner">', "<div class={['schedule__inner', so_o?.container]}>")
      .replace('<div class="schedule__intro">', "<div class={['schedule__intro', so_o?.intro]}>");
    expect(codePartAncestors(def).get('heading')).toEqual(['root', 'container', 'intro']);
    expect(codePartAncestors(def).get('time')).toEqual(['root', 'container', 'item']);
    const hidden = (overrides: InstanceNode['overrides'], parts: string[]) => codePartsHidden(def, { ...node, overrides }, parts);
    expect(hidden({}, ['heading'])).toBe(false);
    expect(hidden({ intro: { base: { hidden: true } } }, ['heading'])).toBe(true);
    expect(hidden({ intro: { base: { hidden: true } } }, ['item', 'time'])).toBe(false);
    expect(hidden({ container: { base: { hidden: true } } }, ['item', 'time'])).toBe(true);
    expect(hidden({ container: { base: { hidden: true } } }, ['action'])).toBe(true);
    // Hidden on phones alone, larger screens still show it; hidden on phones and the rest by the part inside, nowhere.
    expect(hidden({ container: { phone: { hidden: true } } }, ['heading'])).toBe(false);
    expect(
      hidden({ container: { phone: { hidden: true } }, heading: { tablet: { hidden: true }, desktop: { hidden: true } } }, ['heading'])
    ).toBe(true);
  });
});
