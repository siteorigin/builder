/**
 * The call links a phone number's replacement leaves behind (#6411): a batch that changes only a label's words is told
 * which destinations still dial the old number, and takes the ones chosen with it. Nothing else of the site's is listed.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GraphNode, InstanceNode, LinkValue, ListItem, ProjectState, PropSchema, RichText } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { childLists } from '@engine/tree';
import { applyOperations } from '@pipeline/apply';
import { callLinksLeft, contentFields, findContent, partKey, planReplace, type ContentMatch } from '@shared/find-content';
import type { QueryContext } from '../../src/renderer/src/lib/project-worker/protocol';
import { callKey, type ReplaceAsk, type ReplaceReview } from '../../src/renderer/src/lib/project-worker/queries/plan-replace';
import planAnswer from '../../src/renderer/src/lib/project-worker/queries/plan-replace.worker-query';
import { HOST_ONLY } from '../../src/renderer/src/lib/find-guest';
import { restorePacks } from './fixtures/packs';
import { FIND_THEME, registerFindTheme } from './fixtures/find-content-designs';

beforeAll(registerFindTheme);
afterAll(() => restorePacks());

const OLD = '(555) 010-0142';
const DIAL = '+15550100142';
const NEW = '+1 202 555 0138';
const tel = (target: string): LinkValue => ({ type: 'tel', target });

/** The business starter with `nodes` added to its home page. */
function site(nodes: GraphNode[] = []): ProjectState {
  const s = createStarterState('business', 'Test Studio', false, FIND_THEME);
  const home = s.pages[s.site.homePageId];
  for (const n of nodes) {
    home.nodes[n.id] = n;
    home.rootIds.push(n.id);
  }
  return s;
}
const button = (id: string, label: string, target: string): GraphNode => ({
  id,
  kind: 'link',
  label,
  link: tel(target),
  appearance: 'primary'
});
const rich = (id: string, text: RichText): GraphNode => ({ id, kind: 'text', tag: 'p', rich: true, text });
const inNode = (ms: ContentMatch[], id: string) => ms.filter((m) => m.field.nodeId === id);
const linkOf = (s: ProjectState, id: string) => (s.pages[s.site.homePageId].nodes[id] as { link?: LinkValue }).link;
const words = (s: ProjectState, query = OLD) => findContent(s, query).filter((m) => m.kind === 'text' && !m.blocked);
const left = (s: ProjectState, chosen: ContentMatch[], to: string, found: string[] = []) =>
  callLinksLeft(s, chosen, to, planReplace(s, chosen, to), new Set(found));
const rows = (ms: ContentMatch[]) => ms.map((m) => [m.field.nodeId, m.match, m.to]);

describe('the call links a replaced number leaves behind', () => {
  it('lists a button’s link with the number it would dial, and changes it only when it is chosen', () => {
    const s = site([button('n_call', `Call ${OLD}`, DIAL)]);
    const chosen = words(s);
    const calls = left(s, chosen, NEW);
    expect(rows(calls)).toEqual([['n_call', DIAL, '+12025550138']]);

    const textOnly = applyOperations(s, planReplace(s, chosen, NEW).operations).state;
    expect(linkOf(textOnly, 'n_call')).toEqual(tel(DIAL));

    const plan = planReplace(s, [...chosen, ...calls], NEW);
    expect(plan.error).toBeUndefined();
    expect(plan.changes.some((c) => c.knockOn)).toBe(false);
    const after = applyOperations(s, plan.operations).state;
    expect(linkOf(after, 'n_call')).toEqual(tel('+12025550138'));
    expect(findContent(after, DIAL)).toEqual([]);
    expect(left(s, [...chosen, ...calls], NEW)).toEqual([]);
  });

  it('lists a list item’s link, which a chosen text keeps as it is', () => {
    const s = site();
    const footer = s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode;
    footer.props.contact = [
      { id: 'i_one', label: OLD, link: tel(DIAL) },
      { id: 'i_two', label: '+44 20 7946 0018', link: tel('+442079460018') }
    ] as ListItem[];
    const chosen = words(s);
    const calls = left(s, chosen, NEW);
    expect(calls.map((m) => [m.field.label, m.match, m.to])).toEqual([[expect.stringContaining('Destination'), DIAL, '+12025550138']]);
    const after = applyOperations(s, planReplace(s, [...chosen, ...calls], NEW).operations).state;
    const items = (after.site.shell.footer.nodes[footer.id] as InstanceNode).props.contact as ListItem[];
    expect(items.map((i) => [i.label, (i.link as LinkValue).target])).toEqual([
      [NEW, '+12025550138'],
      ['+44 20 7946 0018', '+442079460018']
    ]);
  });

  it('lists a link with other words, and leaves out other numbers and a link whose own label was not chosen', () => {
    const s = site([
      button('n_one', OLD, DIAL),
      button('n_two', OLD, DIAL),
      button('n_us', 'Call us', DIAL),
      button('n_other', 'Call the office', '+15550100143')
    ]);
    const chosen = words(s).filter((m) => m.field.nodeId === 'n_one');
    expect(chosen).toHaveLength(1);
    expect(left(s, chosen, NEW).map((m) => m.field.nodeId)).toEqual(['n_one', 'n_us']);
  });

  it('leaves out the links the search lists itself', () => {
    const s = site([button('n_call', '555 010 0142', '555 010 0142')]);
    const found = findContent(s, '555 010 0142');
    const listed = found.filter((m) => m.kind === 'link').map(partKey);
    expect(listed).toHaveLength(1);
    const chosen = found.filter((m) => m.kind === 'text');
    expect(left(s, chosen, NEW, listed)).toEqual([]);
    expect(left(s, chosen, NEW)).toHaveLength(1);
  });

  it('works out the whole new number from a part of it, however many parts changed', () => {
    const s = site([button('n_call', '+1 555 555 0142', '+15555550142')]);
    const own = (query: string) => inNode(words(s, query), 'n_call');
    expect(left(s, own('0142'), '0138').map((m) => m.to)).toEqual(['+15555550138']);
    expect(left(s, own('555'), '202').map((m) => m.to)).toEqual(['+12022020142']);
  });

  it('lists nothing when the new words show the same number, or no number was replaced', () => {
    const s = site([button('n_call', `Call ${OLD}`, DIAL)]);
    expect(left(s, words(s), '555-010-0142')).toEqual([]);
    expect(left(s, words(s), '+1 555 010 0142')).toEqual([]);
    expect(left(s, words(s, 'Call'), 'Ring')).toEqual([]);
  });

  it('lists the link, to be opened, when the new words show no number or several', () => {
    const s = site([button('n_call', `Call ${OLD}`, DIAL)]);
    for (const to of ['us today', '+1 202 555 0138 or +1 202 555 0139', ''])
      expect(rows(left(s, words(s), to))).toEqual([['n_call', DIAL, undefined]]);
  });

  it('takes a number without its area code to mean only the links its own labels dial, where links differ', () => {
    const s = site([
      button('n_dc', '555-0142', '+12025550142'),
      button('n_dc2', 'Call Washington', '+12025550142'),
      button('n_boston', 'Call Boston', '+16175550142')
    ]);
    expect(left(s, words(s, '555-0142'), '555-0138').map((m) => [m.field.nodeId, m.to])).toEqual([
      ['n_dc', '+12025550138'],
      ['n_dc2', '+12025550138']
    ]);
  });

  it('lists a link for a number written whole in words that label nothing', () => {
    const s = site([rich('n_text', [{ type: 'p', spans: [{ text: `Ring ${OLD}` }] }]), button('n_us', 'Call us', DIAL)]);
    expect(rows(left(s, words(s), NEW))).toEqual([['n_us', DIAL, '+12025550138']]);
  });

  it('holds a link only the inspector can change, and leaves it out of the batch', () => {
    const s = site([button('n_call', OLD, DIAL)]);
    const home = s.pages[s.site.homePageId];
    // A code component that reads its link as a setting of its own.
    const def = Object.values(s.components).find((c) => c.kind === 'code')!;
    s.components.def_caller = {
      ...structuredClone(def),
      id: 'def_caller',
      componentId: 'custom.caller',
      custom: true,
      managed: false,
      source: '<script>let { callLink } = $props();</script><p>{callLink?.href}</p>',
      properties: { callLink: { type: 'link', label: 'Calls', default: tel(DIAL) } }
    } as unknown as (typeof s.components)[string];
    home.nodes.n_code = { id: 'n_code', kind: 'instance', definitionId: 'def_caller', props: {}, overrides: {} } as unknown as GraphNode;
    home.rootIds.push('n_code');
    const chosen = words(s);
    const held = inNode(left(s, chosen, NEW), 'n_code');
    expect(held.map((m) => [m.match, m.blocked])).toEqual([[DIAL, expect.stringContaining('Change it in the inspector.')]]);
    expect(planReplace(s, [...chosen, ...held], NEW).operations).toEqual(planReplace(s, chosen, NEW).operations);
  });

  it('never takes a number without its area code for one that only ends the same way', () => {
    const text = (id: string, words: string) => rich(id, [{ type: 'p', spans: [{ text: words }] }]);
    // Nothing says the plain words mean Boston's number.
    const boston = site([text('n_text', 'Ring 555-0142'), button('n_boston', 'Call Boston', '+16175550142')]);
    expect(left(boston, words(boston, '555-0142'), '555-0138')).toEqual([]);
    // Nor does a button that dials the number just as it is written, beside Boston's.
    const local = site([button('n_local', '555-0142', '5550142'), button('n_boston', 'Call Boston', '+16175550142')]);
    expect(rows(left(local, words(local, '555-0142'), '555-0138'))).toEqual([['n_local', '5550142', '5550138']]);
    // Beside a number written whole, only that one's link is listed.
    const both = site([
      text('n_whole', '+1 202 555-0142'),
      text('n_short', '555-0142'),
      button('n_dc', 'Call Washington', '+12025550142'),
      button('n_boston', 'Call Boston', '+16175550142')
    ]);
    expect(rows(left(both, words(both, '-0142'), '-0138'))).toEqual([['n_dc', '+12025550142', '+12025550138']]);
  });

  it('pairs each button of a list item with its own label', () => {
    const s = site();
    const footer = s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode;
    // A second button in each contact detail, with a label and a destination of its own.
    const def = (s.components[footer.definitionId] = structuredClone(s.components[footer.definitionId]));
    const list = def.properties.contact as Extract<PropSchema, { type: 'list' }>;
    Object.assign(list.fields, { label2: list.fields.label, link2: list.fields.link });
    const nodes = def.tree!.nodes;
    const first = Object.values(nodes).find(
      (n) => n.kind === 'link' && JSON.stringify(n.label) === '{"$item":"label"}' && n.name === 'Contact detail'
    )!;
    nodes.second = { ...structuredClone(first), id: 'second', label: { $item: 'label2' }, link: { $item: 'link2' } } as GraphNode;
    const repeat = Object.values(nodes).find((n) => childLists(n).some((c) => c.ids.includes(first.id)))!;
    childLists(repeat)
      .find((c) => c.ids.includes(first.id))!
      .ids.push('second');
    footer.props.contact = [
      { id: 'i_one', label: '555-0142', link: tel('+12025550142'), label2: 'Call Boston', link2: tel('+16175550142') }
    ] as ListItem[];
    const calls = left(s, words(s, '555-0142'), '555-0138');
    expect(calls.map((m) => [m.match, m.to])).toEqual([['+12025550142', '+12025550138']]);
  });

  it('leaves out a link whose label still shows the old number beside the new one', () => {
    const s = site([button('n_call', `Call ${DIAL} or text ${DIAL}`, DIAL)]);
    expect(left(s, words(s, `text ${DIAL}`), 'text +12025550138')).toEqual([]);
    expect(left(s, words(s, `Call ${DIAL}`), 'Call +12025550138')).toEqual([]);
    // Words that join the second number to a new one no longer show the old one.
    const joined = site([button('n_call', 'Call 555-0142 then 555-0142', '+12025550142')]);
    expect(left(joined, words(joined, '555-0142 then'), '+1 617')).toHaveLength(1);
  });

  it('reads the new number in the whole label, with digits beside the words replaced', () => {
    const s = site([button('n_uk', 'UK callers: +44 then 7946-0018', '+442079460018')]);
    expect(left(s, words(s, 'then 7946'), '20 7947').map((m) => m.to)).toEqual(['+442079470018']);
  });

  it('lists a short number’s link, and no longer number that ends with it', () => {
    const s = site([button('n_short', 'Call 116117', '116117'), button('n_long', 'Call us', '+4930116117')]);
    expect(rows(left(s, words(s, 'Call 116117'), 'Call 116123'))).toEqual([['n_short', '116117', '116123']]);
    expect(rows(left(s, words(s, 'Call 116117'), 'Call 116123 or +1 202 555 0138'))).toEqual([['n_short', '116117', undefined]]);
    expect(left(s, words(s, 'Call 116117'), 'Call 116117 or +1 202 555 0138')).toEqual([]);
  });

  it('follows each linked run of rich text on its own', () => {
    const s = site([
      rich('n_rich', [
        {
          type: 'p',
          spans: [
            { text: '(555) 010', link: tel(DIAL), strong: true },
            { text: '-0142', link: tel(DIAL) },
            { text: ' or ' },
            { text: OLD, link: tel(DIAL) }
          ]
        }
      ] as unknown as RichText)
    ]);
    const chosen = words(s).slice(0, 1);
    const calls = left(s, chosen, NEW);
    expect(rows(calls)).toEqual([['n_rich', DIAL, '+12025550138']]);
    const after = applyOperations(s, planReplace(s, [...chosen, ...calls], NEW).operations).state;
    const found = contentFields(after).find((f) => f.nodeId === 'n_rich')!.value as Array<{
      spans: Array<{ text: string; link?: LinkValue }>;
    }>;
    expect(found[0].spans.filter((x) => x.link).map((x) => [x.text, x.link!.target])).toEqual([
      [NEW, '+12025550138'],
      [OLD, DIAL]
    ]);
  });
});

describe('reviewing them in the project worker', () => {
  const review = (state: ProjectState, over: Partial<ReplaceAsk>): ReplaceReview => {
    const ask: ReplaceAsk = {
      chosen: words(state),
      replacement: NEW,
      listed: [],
      calls: [],
      listedWords: [],
      labelsOff: [],
      sample: null,
      role: null,
      grant: null,
      ...over
    };
    const steps = planAnswer.run(ask, { state } as QueryContext);
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value as ReplaceReview;
    }
  };

  it('keeps listing a link once chosen, and plans it with the words', () => {
    const s = site([button('n_call', OLD, DIAL)]);
    const before = review(s, {});
    expect(JSON.stringify(before.plan.operations)).not.toContain('12025550138');
    const after = review(s, { calls: before.calls.map((m) => callKey(s, m)) });
    expect(after.calls).toEqual(before.calls);
    expect(linkOf(applyOperations(s, after.plan.operations).state, 'n_call')).toEqual(tel('+12025550138'));
  });

  it('holds a link a guest’s role does not change, chosen or not', () => {
    const s = site([button('n_call', OLD, DIAL)]);
    const grant = { props: {}, paused: false } as unknown as ReplaceAsk['grant'];
    const held = review(s, { role: 'copy-editor', grant });
    expect(held.calls.map((m) => [m.blocked, m.hostOnly])).toEqual([[HOST_ONLY, true]]);
    const asked = review(s, { role: 'copy-editor', grant, calls: held.calls.map((m) => callKey(s, m)) });
    expect(asked.plan).toEqual(held.plan);
  });
});
