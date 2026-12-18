/**
 * Removing a starter's sample contact detail (#6832): the contact details that show only it go whole, with their label
 * and icon, so the published page never shows a card with nothing to reach. Everything else only loses the words.
 */
import { describe, expect, it } from 'vitest';
import type { InstanceNode, ListItem, ProjectState } from '@shared/types';
import type { SampleContactKind } from '@shared/sample-contact';
import { copyEditableProps } from '@engine/copy-editor';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { contactEntries, entryHolds, findContent, planReplace, sampleContactMatches, type ContentMatch } from '@shared/find-content';
import reviewAnswers from '../../src/renderer/src/lib/project-worker/queries/plan-replace.worker-query';
import type { QueryContext } from '../../src/renderer/src/lib/project-worker/protocol';
import type { ReplaceAsk, ReplaceReview } from '../../src/renderer/src/lib/project-worker/queries/plan-replace';

const fresh = () => createStarterState('business', 'Test Studio', false);
const contactPage = (s: ProjectState) => Object.values(s.pages).find((p) => p.route === '/contact/')!;
const details = (s: ProjectState) =>
  Object.values(contactPage(s).nodes).find(
    (n): n is InstanceNode => n.kind === 'instance' && s.components[n.definitionId]?.componentId === 'contact.details'
  )!;
const footer = (s: ProjectState) => s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode;
const list = (s: ProjectState, node: InstanceNode, prop: string) =>
  (node.props[prop] ?? (s.components[node.definitionId].properties[prop] as { default: unknown }).default) as ListItem[];
const methods = (s: ProjectState) => list(s, details(s), 'items').map((i) => i.label);
const footerDetails = (s: ProjectState) => list(s, footer(s), 'contact').map((i) => i.label);
const sample = (s: ProjectState, kind: SampleContactKind) => sampleContactMatches(s).find((g) => g.kind === kind)?.matches ?? [];

/** What the dialog's worker answers for a removal. */
function review(s: ProjectState, chosen: ContentMatch[], kind: SampleContactKind | null, over: Partial<ReplaceAsk> = {}): ReplaceReview {
  const ask: ReplaceAsk = {
    chosen,
    replacement: '',
    listed: chosen.filter((m) => m.kind === 'link').map((m) => `${m.field.key}|${m.part}`),
    listedWords: [],
    calls: [],
    labelsOff: [],
    sample: kind,
    role: null,
    grant: null,
    ...over
  };
  const steps = reviewAnswers.run(ask, { state: s } as QueryContext);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value as ReplaceReview;
  }
}
const applied = (s: ProjectState, r: ReplaceReview) => {
  expect(r.plan.error).toBeUndefined();
  return applyOperations(s, r.plan.operations).state;
};
/** The business starter with an edit of one of Contact's methods. */
const edited = (label: string, value: Record<string, unknown>) => {
  const s = fresh();
  const node = details(s);
  const itemId = list(s, node, 'items').find((i) => i.label === label)!.id;
  const owner = { kind: 'page' as const, id: contactPage(s).id };
  return applyOperations(s, [{ type: 'instance.setProp', owner, nodeId: node.id, prop: 'items', itemId, value }]).state;
};

describe('removing a starter’s sample contact detail (#6832)', () => {
  it('takes the sample street address off Contact and the footer whole, as one batch, and keeps every other detail', () => {
    const s = fresh();
    const r = review(s, sample(s, 'address'), 'address');
    expect(r.plan.operations.map((o) => o.type)).toEqual(['instance.listRemove', 'instance.listRemove']);
    expect(r.entries.map((e) => [e.prop, e.label, e.icon, e.link, e.matches.length])).toEqual([
      ['items', 'Studio', true, undefined, 1],
      ['contact', undefined, undefined, undefined, 1]
    ]);
    expect(r.plan.replaced).toHaveLength(2);
    // The label that goes with them is in the detail, so the dialog says it on its row.
    expect(r.plan.changes.filter((c) => c.knockOn).map((c) => [c.before, entryHolds(r.entries[0], c.field)])).toEqual([['Studio', true]]);
    const after = applied(s, r);
    expect(methods(after)).toEqual(['Email', 'Phone', 'Hours']);
    expect(list(after, details(after), 'items')).toEqual(list(s, details(s), 'items').filter((i) => i.label !== 'Studio'));
    expect(list(after, footer(after), 'contact')).toEqual(list(s, footer(s), 'contact').slice(0, 2));
    expect(sample(after, 'address')).toEqual([]);
  });

  it('removes only the places chosen', () => {
    const s = fresh();
    const onPage = sample(s, 'address').filter((m) => m.field.owner.kind === 'page');
    const after = applied(s, review(s, onPage, 'address'));
    expect(methods(after)).toEqual(['Email', 'Phone', 'Hours']);
    expect(footerDetails(after)).toEqual(footerDetails(s));
  });

  it('takes a sample phone number with the link that dials it, chosen or not', () => {
    const s = fresh();
    for (const chosen of [sample(s, 'phone'), sample(s, 'phone').filter((m) => m.kind === 'text')]) {
      const after = applied(s, review(s, chosen, 'phone'));
      expect(methods(after)).toEqual(['Email', 'Studio', 'Hours']);
      expect(footerDetails(after)).toEqual(['hello@example.com', '12 Harbor Lane, Millbrook']);
    }
  });

  it('names only the links outside the contact details as ones that need an address', () => {
    const s = fresh();
    const chosen = sample(s, 'email');
    const r = review(s, chosen, 'email');
    expect(r.plan.error).toBeDefined();
    const action = chosen.filter((m) => m.field.label === 'Action link');
    expect(r.refused).toEqual(action.map((m) => m.id));
    expect(r.remainderOk).toBe(true);
    const after = applied(
      s,
      review(
        s,
        chosen.filter((m) => !r.refused.includes(m.id)),
        'email'
      )
    );
    expect(methods(after)).toEqual(['Phone', 'Studio', 'Hours']);
    expect(footerDetails(after)).toEqual(['+1 555 0134', '12 Harbor Lane, Millbrook']);
  });

  it('clears only the words in an ordinary search for the same text', () => {
    const s = fresh();
    const found = findContent(s, '12 Harbor Lane, Millbrook');
    const r = review(s, found, null);
    expect(r.entries).toEqual([]);
    expect(r.plan).toEqual(planReplace(s, found, ''));
    const after = applied(s, r);
    expect(list(after, details(after), 'items')).toEqual(
      list(s, details(s), 'items').map((i) => (i.label === 'Studio' ? { ...i, value: '' } : i))
    );
  });

  it('refuses to empty a contact detail that holds something of the business’s own, and never removes it', () => {
    for (const s of [
      edited('Studio', { link: { type: 'url', target: 'https://repairs.example/service-area' } }),
      edited('Studio', { link: { type: 'email', target: 'jo@repairs.example' } }),
      edited('Studio', { label: '021 555 0123' }),
      edited('Studio', { label: 'Call 10111' }),
      edited('Studio', { label: '22 Oak Road, Cape Town' }),
      edited('Studio', { label: 'jo@repairs.example' }),
      edited('Studio', { label: 'We come to you anywhere between Millbrook and the coast' })
    ]) {
      const chosen = sample(s, 'address');
      const r = review(s, chosen, 'address');
      expect(r.plan.operations).toEqual([]);
      expect(r.plan.error).toMatch(/^Contact methods › .* › Value on Contact would be left empty beside details of your own\./);
      expect(r.entries.map((e) => e.prop)).toEqual(['contact']);
      // Left out, the rest goes.
      const rest = chosen.filter((m) => m.field.owner.kind === 'shell');
      const after = applied(s, review(s, rest, 'address'));
      expect(methods(after)).toEqual(methods(s));
      expect(footerDetails(after)).toHaveLength(2);
    }
    // A label that runs the sample into an address of the business's own.
    const joined = edited('Email', { label: "o'hello@example.com" });
    expect(contactEntries(joined, sample(joined, 'email'), 'email').map((e) => e.keeps)).toEqual([true, undefined]);
    // An email card that copies the business in.
    const copied = edited('Email', { link: { type: 'email', target: 'hello@example.com?cc=jo%40repairs.example' } });
    expect(contactEntries(copied, sample(copied, 'email'), 'email').map((e) => [e.prop, e.keeps])).toEqual([
      ['items', true],
      ['contact', undefined]
    ]);
  });

  it('only loses the words where more are written beside them, or the list’s design never had the sample', () => {
    const beside = edited('Studio', { value: 'Post only: 12 Harbor Lane, Millbrook' });
    const onPage = sample(beside, 'address').filter((m) => m.field.owner.kind === 'page');
    expect(contactEntries(beside, onPage, 'address')).toEqual([]);
    const left = applied(beside, review(beside, onPage, 'address'));
    expect(list(left, details(left), 'items').find((i) => i.label === 'Studio')!.value).toMatch(/^Post only:\s*$/);
    const own = fresh();
    const schema = own.components[details(own).definitionId].properties.items as { default: ListItem[] };
    details(own).props.items = structuredClone(list(own, details(own), 'items'));
    schema.default = schema.default.filter((i) => i.label !== 'Studio');
    expect(contactEntries(own, sample(own, 'address'), 'address').map((e) => e.prop)).toEqual(['contact']);
    // One of two in the field chosen: the other is still there to read.
    const twice = edited('Studio', { value: '12 Harbor Lane, Millbrook / 12 Harbor Lane, Millbrook' });
    const both = sample(twice, 'address').filter((m) => m.field.owner.kind === 'page');
    expect(both).toHaveLength(2);
    expect(contactEntries(twice, both.slice(0, 1), 'address')).toEqual([]);
    expect(contactEntries(twice, both, 'address')[0].matches).toEqual(both.map((m) => m.id));
    // A label that repeats the sample has nothing else to keep.
    for (const [kind, from, label] of [
      ['email', 'Email', 'Email hello@example.com'],
      ['phone', 'Phone', 'Call +1 555 0134']
    ] as const) {
      const s = edited(from, { label });
      const onPage = sample(s, kind).filter((m) => m.field.owner.kind === 'page' && m.field.label !== 'Action link');
      expect(methods(applied(s, review(s, onPage, kind)))).toEqual(methods(s).filter((l) => l !== label));
    }
    // A label of the owner's own goes with the address it names.
    const relabelled = edited('Studio', { label: 'Workshop' });
    expect(contactEntries(relabelled, sample(relabelled, 'address'), 'address')[0].label).toBe('Workshop');
  });

  it('says why when Content mode or a guest’s role keeps the list as it is', () => {
    const s = fresh();
    const chosen = sample(s, 'address');
    const content = structuredClone(s);
    content.manifest.editingMode = 'content';
    const held = review(content, chosen, 'address');
    expect(held.plan.operations).toEqual([]);
    expect(held.plan.error).toContain('Content mode');
    const grant = { props: copyEditableProps(s), paused: false };
    expect(review(s, chosen, 'address', { role: 'copy-editor', grant }).guestRefusal).toBeTruthy();
    expect(review(s, chosen, 'address', { role: 'collaborator' }).guestRefusal).toBeNull();
  });
});
