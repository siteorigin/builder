/**
 * The labels a call link's replacement leaves behind (#6815): a batch that changes only where a call link goes is told
 * which of the link's own words still show the old number, and changes them with it unless they are left out, so a
 * button never reads one number and dials another. Nothing else of the site's is listed.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GraphNode, InstanceNode, LinkValue, ListItem, ProjectState, PropSchema, RichText } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { childLists } from '@engine/tree';
import { applyOperations } from '@pipeline/apply';
import { CONTACT_LINK_MISMATCH, contactLinkDiagnostics } from '@pipeline/validate';
import { callLabelsLeft, contentFields, findContent, partKey, planReplace, type ContentMatch } from '@shared/find-content';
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
const NEW = '+442079460142';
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
const node = (s: ProjectState, id: string) => s.pages[s.site.homePageId].nodes[id] as { label?: string; link?: LinkValue };
const footerOf = (s: ProjectState) => s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode;
/** The call links a search for `query` finds, as the author chose them. */
const links = (s: ProjectState, query = DIAL) => findContent(s, query).filter((m) => m.kind === 'link' && !m.blocked);
const left = (s: ProjectState, chosen: ContentMatch[], to = NEW, found: ContentMatch[] = []) =>
  callLabelsLeft(
    s,
    chosen,
    to,
    planReplace(s, chosen, to),
    found.filter((m) => m.kind === 'text').map((m) => [partKey(m), m.start, m.end] as const)
  );
const rows = (ms: ContentMatch[]) => ms.map((m) => [m.field.nodeId, m.match, m.to]);
const mismatches = (s: ProjectState) => contactLinkDiagnostics(s).filter((d) => d.code === CONTACT_LINK_MISMATCH);

describe('the labels a replaced call link leaves behind', () => {
  it('lists a button’s number with the one it will dial, and changes both in one batch only with it', () => {
    const s = site([button('n_call', `Call ${OLD}`, DIAL)]);
    const chosen = links(s);
    const labels = left(s, chosen);
    expect(rows(labels)).toEqual([['n_call', OLD, NEW]]);

    // Left out, the destination changes alone: a deliberate choice.
    const linkOnly = applyOperations(s, planReplace(s, chosen, NEW).operations).state;
    expect(node(linkOnly, 'n_call')).toMatchObject({ label: `Call ${OLD}`, link: tel(NEW) });

    const plan = planReplace(s, [...chosen, ...labels], NEW);
    expect(plan.error).toBeUndefined();
    const after = applyOperations(s, plan.operations).state;
    expect(node(after, 'n_call')).toMatchObject({ label: `Call ${NEW}`, link: tel(NEW) });
    expect(plan.replaced!.sort()).toEqual([...chosen, ...labels].map((m) => m.id).sort());
  });

  it('changes a shared footer’s label and a list item’s value with their links, and leaves no mismatch behind', () => {
    const s = site();
    const footer = footerOf(s);
    footer.props.contact = [
      { id: 'i_one', label: `Call ${OLD}`, link: tel(DIAL) },
      { id: 'i_two', label: '+44 20 7946 0018', link: tel('+442079460018') }
    ] as ListItem[];
    const contact = Object.values(s.pages).find((p) => p.route === '/contact/')!;
    const details = Object.values(contact.nodes).find(
      (n) => n.kind === 'instance' && s.components[n.definitionId]?.componentId === 'contact.details'
    ) as InstanceNode;
    details.props.items = [{ id: 'i_phone', label: 'Phone', value: OLD, link: tel(DIAL) }] as ListItem[];

    const chosen = links(s);
    expect(chosen).toHaveLength(2);
    const before = mismatches(s).length;
    const linkOnly = applyOperations(s, planReplace(s, chosen, NEW).operations).state;
    expect(mismatches(linkOnly).length).toBe(before + 2);

    const labels = left(s, chosen);
    expect(labels.map((m) => [m.field.owner.kind, m.match, m.to]).sort()).toEqual([
      ['page', OLD, NEW],
      ['shell', OLD, NEW]
    ]);
    // The row title beside the number ("Phone") is no label of the link.
    expect(labels.some((m) => m.match === 'Phone' || m.field.label.endsWith('Label'))).toBe(false);

    const after = applyOperations(s, planReplace(s, [...chosen, ...labels], NEW).operations).state;
    expect(mismatches(after).length).toBe(before);
    expect((footerOf(after).props.contact as ListItem[]).map((i) => [i.label, (i.link as LinkValue).target])).toEqual([
      [`Call ${NEW}`, NEW],
      ['+44 20 7946 0018', '+442079460018']
    ]);
    const placed = after.pages[contact.id].nodes[details.id] as InstanceNode;
    expect((placed.props.items as ListItem[])[0]).toMatchObject({ label: 'Phone', value: NEW, link: tel(NEW) });
  });

  it('holds a label its design also reads somewhere else, as pairing a call link with its words does', () => {
    const s = site();
    const contact = Object.values(s.pages).find((p) => p.route === '/contact/')!;
    const details = Object.values(contact.nodes).find(
      (n) => n.kind === 'instance' && s.components[n.definitionId]?.componentId === 'contact.details'
    ) as InstanceNode;
    // The design shows its action only while it has words (`when`), so those words are read twice.
    details.props.actionLabel = `Call us on ${OLD} today`;
    details.props.actionLink = tel(DIAL);
    details.props.items = [];
    const labels = left(s, links(s));
    expect(labels.map((m) => [m.field.label, m.match, m.to, m.blocked])).toEqual([
      ['Action label', OLD, undefined, expect.stringContaining('may label other links')]
    ]);
  });

  it('writes the whole new number from a part of the destination replaced', () => {
    const s = site([button('n_call', `Call ${OLD}`, DIAL)]);
    const chosen = findContent(s, '0142').filter((m) => m.kind === 'link');
    const labels = left(s, chosen, '0199');
    expect(rows(labels)).toEqual([['n_call', OLD, '+15550100199']]);
    const after = applyOperations(s, planReplace(s, [...chosen, ...labels], '0199').operations).state;
    expect(node(after, 'n_call')).toMatchObject({ label: 'Call +15550100199', link: tel('+15550100199') });
  });

  it('asks again about a number written for home that the new destination no longer dials, and not one it still does', () => {
    const s = site([button('n_call', 'Call (202) 555-0142', '+12025550142')]);
    const chosen = links(s, '+12025550142');
    // The same number dialled from home: the words still show it.
    expect(left(s, chosen, '2025550142')).toEqual([]);
    // Only its last digits: those dial another number than the words show.
    expect(rows(left(s, chosen, '5550142'))).toEqual([['n_call', '(202) 555-0142', '5550142']]);
    // Another country's number ending the same way: the words, written for home, still show the old one.
    expect(rows(left(s, chosen, '+442025550142'))).toEqual([['n_call', '(202) 555-0142', '+442025550142']]);
  });

  it('lists nothing for words without the old number, or a link that still dials it', () => {
    const s = site([
      button('n_us', 'Call us', DIAL),
      button('n_other', 'Call (555) 010-0143', DIAL),
      button('n_new', `Call ${NEW}`, DIAL),
      button('n_mail', OLD, '+15550100143')
    ]);
    expect(left(s, links(s))).toEqual([]);
    expect(left(s, links(s), '+1 555 010 0142')).toEqual([]);
  });

  it('leaves out words the search lists itself, or a chosen match changes', () => {
    const s = site([button('n_call', DIAL, DIAL)]);
    const found = findContent(s, DIAL);
    expect(found.map((m) => m.kind).sort()).toEqual(['link', 'text']);
    const chosen = found.filter((m) => m.kind === 'link');
    expect(left(s, chosen, NEW, found)).toEqual([]);
    expect(left(s, found)).toEqual([]);
    expect(rows(left(s, chosen))).toEqual([['n_call', DIAL, NEW]]);
  });

  it('holds words that show more than one number, to be changed in the inspector', () => {
    const s = site([button('n_call', `Call ${OLD} or 020 7946 0018`, DIAL)]);
    const labels = left(s, links(s));
    expect(labels.map((m) => [m.match, m.to, m.blocked])).toEqual([
      [OLD, undefined, expect.stringContaining('more than one phone number')]
    ]);
    expect(planReplace(s, [...links(s), ...labels], NEW).operations).toEqual(planReplace(s, links(s), NEW).operations);
  });

  it('holds a label the design shows on another link too', () => {
    const s = site();
    const footer = footerOf(s);
    // A second button in each contact detail, showing the same label with a destination of its own.
    const def = (s.components[footer.definitionId] = structuredClone(s.components[footer.definitionId]));
    const list = def.properties.contact as Extract<PropSchema, { type: 'list' }>;
    Object.assign(list.fields, { link2: list.fields.link });
    const nodes = def.tree!.nodes;
    const first = Object.values(nodes).find((n) => n.kind === 'link' && n.name === 'Contact detail')!;
    nodes.second = { ...structuredClone(first), id: 'second', link: { $item: 'link2' } } as GraphNode;
    const repeat = Object.values(nodes).find((n) => childLists(n).some((c) => c.ids.includes(first.id)))!;
    childLists(repeat)
      .find((c) => c.ids.includes(first.id))!
      .ids.push('second');
    footer.props.contact = [{ id: 'i_one', label: OLD, link: tel(DIAL), link2: tel(DIAL) }] as ListItem[];
    const chosen = links(s).filter((m) => m.field.source?.kind === 'prop' && m.field.source.field === 'link');
    expect(chosen).toHaveLength(1);
    expect(left(s, chosen).map((m) => [m.match, m.to, m.blocked])).toEqual([
      [OLD, undefined, expect.stringContaining('may label other links')]
    ]);
  });

  it('holds a list’s label when the design hands the whole list to a section inside it', () => {
    const s = site();
    const footer = footerOf(s);
    const def = (s.components[footer.definitionId] = structuredClone(s.components[footer.definitionId]));
    const nodes = def.tree!.nodes;
    const inner = Object.values(s.components).find((c) => c.componentId === 'contact.details')!;
    // The same contact details shown again by another section, which may pair their labels with other links.
    nodes.nested = {
      id: 'nested',
      kind: 'instance',
      definitionId: inner.id,
      props: { items: { $prop: 'contact' } },
      overrides: {}
    } as GraphNode;
    childLists(nodes[def.tree!.rootIds[0]])[0].ids.push('nested');
    footer.props.contact = [{ id: 'i_one', label: OLD, link: tel(DIAL) }] as ListItem[];
    const chosen = links(s).filter((m) => m.field.owner.kind === 'shell');
    expect(chosen).toHaveLength(1);
    expect(left(s, chosen).map((m) => [m.match, m.to, m.blocked])).toEqual([
      [OLD, undefined, expect.stringContaining('may label other links')]
    ]);
  });

  it('offers a rich text link’s number when other words of its paragraph are listed', () => {
    const s = site([
      rich('n_rich', [
        { type: 'p', spans: [{ text: 'Ring ' }, { text: OLD, link: tel(DIAL) }, { text: ` or quote ${DIAL}` }] }
      ] as unknown as RichText)
    ]);
    const found = findContent(s, DIAL);
    expect(found.map((m) => m.kind).sort()).toEqual(['link', 'text']);
    // The quoted number is chosen too, and the label is still offered: they are different words of one paragraph.
    const labels = left(s, found, NEW, found);
    expect(rows(labels)).toEqual([['n_rich', OLD, NEW]]);
    const after = applyOperations(s, planReplace(s, [...found, ...labels], NEW).operations).state;
    const spans = (
      contentFields(after).find((f) => f.nodeId === 'n_rich')!.value as Array<{ spans: Array<{ text: string; link?: LinkValue }> }>
    )[0].spans;
    expect(spans.map((x) => [x.text, x.link?.target])).toEqual([
      ['Ring ', undefined],
      [NEW, NEW],
      [` or quote ${NEW}`, undefined]
    ]);
    // Words that cover the number itself are the author's choice.
    const covering = [{ ...found[0], kind: 'text' as const, part: labels[0].part, start: labels[0].start + 2, end: labels[0].end + 3 }];
    expect(
      left(
        s,
        found.filter((m) => m.kind === 'link'),
        NEW,
        covering
      )
    ).toEqual([]);
  });

  it('holds a rich text link’s number that digits beside the link may be part of', () => {
    for (const before of ['Line 2 ', 'Call +1 ']) {
      const s = site([
        rich('n_rich', [
          { type: 'p', spans: [{ text: before }, { text: '(207) 946-0142', link: tel('+12079460142') }] }
        ] as unknown as RichText)
      ]);
      expect(left(s, links(s, '+12079460142')).map((m) => [m.match, m.to, m.blocked])).toEqual([
        ['(207) 946-0142', undefined, expect.stringContaining('runs on past the link')]
      ]);
    }
  });

  it('changes only the linked run of rich text whose destination changed, keeping its formatting', () => {
    const s = site([
      rich('n_rich', [
        {
          type: 'p',
          spans: [
            { text: 'Ring ' },
            { text: '(555) 010', link: tel(DIAL), strong: true },
            { text: '-0142', link: tel(DIAL) },
            { text: ' or ' },
            { text: OLD, link: tel(DIAL) }
          ]
        }
      ] as unknown as RichText)
    ]);
    const chosen = findContent(s, '0142')
      .filter((m) => m.kind === 'link')
      .slice(0, 1);
    expect(chosen).toHaveLength(1);
    const labels = left(s, chosen, '0199');
    expect(rows(labels)).toEqual([['n_rich', OLD, '+15550100199']]);
    const after = applyOperations(s, planReplace(s, [...chosen, ...labels], '0199').operations).state;
    const spans = (
      contentFields(after).find((f) => f.nodeId === 'n_rich')!.value as Array<{
        spans: Array<{ text: string; link?: LinkValue; strong?: boolean }>;
      }>
    )[0].spans;
    expect(spans.map((x) => [x.text, x.link?.target, !!x.strong])).toEqual([
      ['Ring ', undefined, false],
      ['+15550100199', '+15550100199', true],
      [' or ', undefined, false],
      [OLD, DIAL, false]
    ]);
  });
});

describe('reviewing them in the project worker', () => {
  const review = (state: ProjectState, over: Partial<ReplaceAsk>): ReplaceReview => {
    const ask: ReplaceAsk = {
      chosen: links(state),
      replacement: NEW,
      listed: [],
      listedWords: [],
      calls: [],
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

  it('changes a label with its link unless it is left out, and keeps listing it either way', () => {
    const s = site([button('n_call', `Call ${OLD}`, DIAL), button('n_two', `Ring ${OLD}`, DIAL)]);
    const paired = review(s, {});
    expect(rows(paired.labels)).toEqual([
      ['n_call', OLD, NEW],
      ['n_two', OLD, NEW]
    ]);
    const both = applyOperations(s, paired.plan.operations).state;
    expect(node(both, 'n_call')).toMatchObject({ label: `Call ${NEW}`, link: tel(NEW) });
    expect(node(both, 'n_two')).toMatchObject({ label: `Ring ${NEW}`, link: tel(NEW) });

    const oneOut = review(s, { labelsOff: [callKey(s, paired.labels[0])] });
    expect(oneOut.labels).toEqual(paired.labels);
    const after = applyOperations(s, oneOut.plan.operations).state;
    expect(node(after, 'n_call')).toMatchObject({ label: `Call ${OLD}`, link: tel(NEW) });
    expect(node(after, 'n_two')).toMatchObject({ label: `Ring ${NEW}`, link: tel(NEW) });
  });

  it('holds a label the project refuses to make longer, and still changes the link and the labels that fit', () => {
    const s = site([button('n_call', 'Call 555-0142', '+12025550142')]);
    const footer = footerOf(s);
    const def = (s.components[footer.definitionId] = structuredClone(s.components[footer.definitionId]));
    const list = def.properties.contact as Extract<PropSchema, { type: 'list' }>;
    (list.fields.label as { maxLength?: number }).maxLength = 14;
    footer.props.contact = [{ id: 'i_one', label: 'Call 555-0142', link: tel('+12025550142') }] as ListItem[];
    const asked = review(s, { chosen: links(s, '+12025550142') });
    expect(asked.labels.map((m) => [m.field.owner.kind, m.to, m.blocked]).sort()).toEqual([
      ['page', NEW, undefined],
      ['shell', undefined, expect.stringContaining('14')]
    ]);
    expect(asked.plan.error).toBeUndefined();
    const after = applyOperations(s, asked.plan.operations).state;
    expect((footerOf(after).props.contact as ListItem[])[0]).toMatchObject({ label: 'Call 555-0142', link: tel(NEW) });
    expect(node(after, 'n_call')).toMatchObject({ label: `Call ${NEW}`, link: tel(NEW) });
  });

  it('holds a label a guest’s role does not change', () => {
    const s = site([button('n_call', `Call ${OLD}`, DIAL)]);
    const grant = { props: {}, paused: false } as unknown as ReplaceAsk['grant'];
    const held = review(s, { role: 'copy-editor', grant });
    expect(held.labels.map((m) => [m.match, m.blocked, m.hostOnly])).toEqual([[OLD, HOST_ONLY, true]]);
    const linkOnly = review(s, { role: 'copy-editor', grant, labelsOff: held.labels.map((m) => callKey(s, m)) });
    expect(held.plan).toEqual(linkOnly.plan);
  });
});
