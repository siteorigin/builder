/**
 * Contact form choices from a collection (#3183): a dropdown, single-choice or multiple-choice question can offer a
 * collection's entries (labelled by one of their fields, filtered by a query, followed by extra choices of its own),
 * worked out each time the site is generated and written into the website as plain choices, so adding, renaming or
 * filtering out an entry in Content changes the form with it.
 */
import { afterAll, describe, expect, it } from 'vitest';
import type { InstanceNode, ListItem, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { EditOperationSchema } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { EngineError } from '@engine/tree';
import { validateState } from '@engine/validate';
import { generateProject, pageFile } from '@generator/index';
import { GenerationCache } from '@generator/cache';
import { effectiveProps } from '@generator/checks';
import { connectedChoices } from '@shared/form-choice-sources';
import { removeRendered, serverHtml } from './generated-site';

afterAll(removeRendered);

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const home = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });

function refusal(s: ProjectState, ...ops: EditOperation[]): string {
  try {
    applyOperations(s, ops);
  } catch (e) {
    expect(e).toBeInstanceOf(EngineError);
    return (e as Error).message;
  }
  throw new Error('Expected the change to be refused.');
}

const OPEN = { field: 'field.availability', op: 'eq', value: 'Open' };

/** A studio with a Workshops collection (three open, one full, one draft) and a contact form on Home asking which one. */
function studio(): { s: ProjectState; formId: string; questionId: string } {
  let s = run(
    createStarterState('business', 'Clay Studio', false),
    { type: 'collection.create', collectionId: 'workshops', kind: 'structured', singularName: 'Workshop', hasBody: false, pages: { detail: true, archive: false }, route: '/workshops/', fields: { availability: { type: 'string', label: 'Availability' }, starts: { type: 'date', label: 'Starts' }, open: { type: 'boolean', label: 'Bookable' } } },
    { type: 'entry.create', collectionId: 'workshops', entryId: 'en_wheel', title: 'Wheel throwing', slug: 'wheel', draft: false, publishedAt: '2026-01-03', values: { availability: 'Open', starts: '2026-02-01' } },
    { type: 'entry.create', collectionId: 'workshops', entryId: 'en_glaze', title: 'Glazing', slug: 'glazing', draft: false, publishedAt: '2026-01-02', values: { availability: 'Open', starts: '2026-03-01' } },
    { type: 'entry.create', collectionId: 'workshops', entryId: 'en_raku', title: 'Raku firing', slug: 'raku', draft: false, publishedAt: '2026-01-01', values: { availability: 'Full', starts: '2026-04-01' } },
    { type: 'entry.create', collectionId: 'workshops', entryId: 'en_kids', title: 'Kids club', slug: 'kids', draft: true, values: { availability: 'Open' } }
  );
  const r = applyOperations(s, [{ type: 'node.insert', owner: home(s), parentId: null, componentId: 'contact.form' }]);
  s = r.state;
  const formId = r.results[0].nodeId as string;
  const form = s.pages[s.site.homePageId].nodes[formId] as InstanceNode;
  s = run(s, { type: 'instance.listInsert', owner: home(s), nodeId: formId, prop: 'fields', item: { label: 'Workshop', type: 'select', required: true } });
  const fields = (s.pages[s.site.homePageId].nodes[formId] as InstanceNode).props.fields as ListItem[];
  expect(form.props.fields).toBeDefined();
  return { s, formId, questionId: fields[fields.length - 1].id };
}

const connect = (s: ProjectState, formId: string, itemId: string, source: Record<string, unknown> | null) =>
  run(s, { type: 'instance.setChoiceSource', owner: home(s), nodeId: formId, itemId, source } as EditOperation);

/** The `fields` the generated Home page hands its contact form. */
function sentFields(files: Map<string, string>, s: ProjectState): Array<Record<string, unknown>> {
  const page = files.get(pageFile(s.pages[s.site.homePageId]))!;
  return JSON.parse(/^\tfields=\{(.*)\}$/m.exec(page)![1]) as Array<Record<string, unknown>>;
}
const offered = (files: Map<string, string>, s: ProjectState, label = 'Workshop') => (sentFields(files, s).find((f) => f.label === label)!.options as Array<{ id: string; label: string; value: string }>).map((o) => [o.label, o.value]);

const formIssues = (s: ProjectState) => validateState(s).filter((d) => d.code === 'FORM_NO_CHOICES' || d.code === 'COLLECTION_SOURCE');

describe('a question offers a collection’s entries', () => {
  it('writes the entries its filter finds, then its extra choices, into the page as plain choices', () => {
    const { s: base, formId, questionId } = studio();
    const s = connect(base, formId, questionId, { query: { collectionId: 'workshops', where: [OPEN] }, labelField: 'title', extras: ['Help me choose'] });
    const files = generateProject(s);
    // Newest first, drafts and the full workshop left out; each sent as its label.
    expect(offered(files, s)).toEqual([
      ['Wheel throwing', 'Wheel throwing'],
      ['Glazing', 'Glazing'],
      ['Help me choose', 'Help me choose']
    ]);
    // Nothing reads the collection in the visitor's browser: the page holds the choices themselves.
    const page = files.get(pageFile(s.pages[s.site.homePageId]))!;
    expect(page).not.toMatch(/workshops|en_wheel.*query|so_pages/);
    expect(formIssues(s)).toEqual([]);
  });

  it('renders the choices as native options a visitor picks from', async () => {
    const { s: base, formId, questionId } = studio();
    const s = connect(base, formId, questionId, { query: { collectionId: 'workshops', where: [OPEN] }, extras: ['Help me choose'] });
    const html = await serverHtml(generateProject(s), 'form-choice-sources-');
    expect(html).toMatch(/<option value="Wheel throwing"[^>]*>Wheel throwing<\/option>/);
    expect(html).toMatch(/<option value="Glazing"[^>]*>Glazing<\/option>/);
    expect(html).toMatch(/<option value="Help me choose"[^>]*>Help me choose<\/option>/);
    expect(html).not.toContain('Raku firing');
  });

  it('follows Content: a new, renamed or filtered-out entry changes the choices, through the generation cache', () => {
    const { s: base, formId, questionId } = studio();
    let s = connect(base, formId, questionId, { query: { collectionId: 'workshops', where: [OPEN], sort: [{ field: 'title', direction: 'asc' }] } });
    const cache = new GenerationCache();
    expect(offered(generateProject(s, {}, cache), s)).toEqual([
      ['Glazing', 'Glazing'],
      ['Wheel throwing', 'Wheel throwing']
    ]);
    s = run(
      s,
      { type: 'entry.create', collectionId: 'workshops', entryId: 'en_hand', title: 'Hand building', slug: 'hand', draft: false, values: { availability: 'Open' } },
      { type: 'entry.update', collectionId: 'workshops', entryId: 'en_glaze', title: 'Glazing basics' },
      { type: 'entry.update', collectionId: 'workshops', entryId: 'en_wheel', values: { availability: 'Full' } }
    );
    const again = generateProject(s, {}, cache);
    expect(offered(again, s)).toEqual([
      ['Glazing basics', 'Glazing basics'],
      ['Hand building', 'Hand building']
    ]);
    expect([...again]).toEqual([...generateProject(s)]);
  });

  it('labels each choice with the field it names, and tells entries with the same label apart', () => {
    const { s: base, formId, questionId } = studio();
    let s = connect(base, formId, questionId, { query: { collectionId: 'workshops', sort: [{ field: 'title', direction: 'asc' }] }, labelField: 'field.availability' });
    expect(offered(generateProject(s), s)).toEqual([
      ['Open', 'Open'],
      ['Full', 'Full'],
      ['Open (wheel)', 'Open (wheel)']
    ]);
    // An entry labelled like an extra choice is told apart from it, so the answers never mix.
    s = connect(base, formId, questionId, { query: { collectionId: 'workshops', where: [OPEN] }, extras: ['Glazing'] });
    expect(offered(generateProject(s), s)).toEqual([
      ['Wheel throwing', 'Wheel throwing'],
      ['Glazing (glazing)', 'Glazing (glazing)'],
      ['Glazing', 'Glazing']
    ]);
  });

  it('keeps an extra choice’s sent value through a rename, and its own choices for when it is disconnected', () => {
    const { s: base, formId, questionId } = studio();
    let s = run(base, { type: 'instance.setProp', owner: home(base), nodeId: formId, prop: 'fields', itemId: questionId, field: 'options', value: ['Pottery', 'Painting'] });
    s = connect(s, formId, questionId, { query: { collectionId: 'workshops', where: [OPEN] }, extras: ['Not sure'] });
    const extra = (s.pages[s.site.homePageId].nodes[formId] as InstanceNode).choiceSources![questionId].extras![0];
    s = connect(s, formId, questionId, { query: { collectionId: 'workshops' }, extras: [{ id: extra.id, label: 'Help me choose' }] });
    expect(offered(generateProject(s), s).at(-1)).toEqual(['Help me choose', 'Not sure']);
    // Disconnected, it offers the choices it kept all along.
    s = connect(s, formId, questionId, null);
    expect((s.pages[s.site.homePageId].nodes[formId] as InstanceNode).choiceSources).toBeUndefined();
    expect(offered(generateProject(s), s)).toEqual([
      ['Pottery', 'Pottery'],
      ['Painting', 'Painting']
    ]);
  });

  it('works for single-choice and multiple-choice questions too, and only while the question offers choices', () => {
    const { s: base, formId, questionId } = studio();
    let s = connect(base, formId, questionId, { query: { collectionId: 'workshops', where: [OPEN] } });
    for (const type of ['choice', 'checkboxes']) {
      s = run(s, { type: 'instance.setProp', owner: home(s), nodeId: formId, prop: 'fields', itemId: questionId, field: 'type', value: type });
      expect(offered(generateProject(s), s).map(([l]) => l)).toEqual(['Wheel throwing', 'Glazing']);
    }
    // A text question has no choices; its connection waits for a switch back.
    s = run(s, { type: 'instance.setProp', owner: home(s), nodeId: formId, prop: 'fields', itemId: questionId, field: 'type', value: 'text' });
    expect(offered(generateProject(s), s)).toEqual([]);
    expect((s.pages[s.site.homePageId].nodes[formId] as InstanceNode).choiceSources).toBeDefined();
    expect(refusal(s, { type: 'instance.setChoiceSource', owner: home(s), nodeId: formId, itemId: questionId, source: { query: { collectionId: 'workshops' } } })).toMatch(/not a dropdown or a single or multiple choice question/);
  });

  it('is what the checks read: the form’s rendered fields offer the entries', () => {
    const { s: base, formId, questionId } = studio();
    const s = connect(base, formId, questionId, { query: { collectionId: 'workshops', where: [OPEN] } });
    const node = s.pages[s.site.homePageId].nodes[formId] as InstanceNode;
    const props = effectiveProps(s, s.components[node.definitionId], node, { props: {} });
    const q = (props.fields as Array<Record<string, unknown>>).find((f) => f.id === questionId)!;
    expect((q.options as Array<{ label: string }>).map((o) => o.label)).toEqual(['Wheel throwing', 'Glazing']);
  });
});

describe('a question with nothing to offer, and connections that cannot work', () => {
  it('reports a question whose query finds nothing, unless it has extra choices', () => {
    const { s: base, formId, questionId } = studio();
    let s = connect(base, formId, questionId, { query: { collectionId: 'workshops', where: [{ field: 'field.availability', op: 'eq', value: 'Waitlist' }] } });
    const [issue] = formIssues(s);
    expect(issue?.code).toBe('FORM_NO_CHOICES');
    expect(issue.message).toMatch(/add an extra choice, or add entries to its collection/);
    s = connect(s, formId, questionId, { query: { collectionId: 'workshops', where: [{ field: 'field.availability', op: 'eq', value: 'Waitlist' }] }, extras: ['Join the waiting list'] });
    expect(formIssues(s)).toEqual([]);
    // A question whose own choices are empty offers the entries, so it has something to pick.
    s = connect(s, formId, questionId, { query: { collectionId: 'workshops' } });
    expect(formIssues(s)).toEqual([]);
  });

  it('refuses a collection, label field or filter the form cannot use', () => {
    const { s, formId, questionId } = studio();
    const set = (source: Record<string, unknown>) => refusal(s, { type: 'instance.setChoiceSource', owner: home(s), nodeId: formId, itemId: questionId, source } as EditOperation);
    expect(set({ query: { collectionId: 'courses' } })).toMatch(/collection “courses”, which the project does not have/);
    expect(set({ query: { collectionId: '$current' } })).toMatch(/collection of the page it is on/);
    expect(set({ query: { collectionId: 'workshops' }, labelField: 'field.colour' })).toMatch(/do not have/);
    expect(set({ query: { collectionId: 'workshops' }, labelField: 'field.open' })).toMatch(/not text a choice can show/);
    expect(set({ query: { collectionId: 'workshops' }, labelField: 'featuredImage' })).toMatch(/not text a choice can show/);
    expect(set({ query: { collectionId: 'workshops', where: [{ field: 'field.starts', op: 'gte', value: 'today' }] } })).toMatch(/today/);
    expect(set({ query: { collectionId: 'workshops', where: [{ field: 'field.level', op: 'eq', value: 'x' }] } })).toMatch(/do not have/);
    // A date labels a choice as readers of the site read it.
    const dated = connect(s, formId, questionId, { query: { collectionId: 'workshops', where: [OPEN] }, labelField: 'field.starts' });
    expect(offered(generateProject(dated), dated).map(([l]) => l)).toEqual([expect.stringMatching(/2026/), expect.stringMatching(/2026/)]);
    expect(refusal(s, { type: 'instance.setChoiceSource', owner: home(s), nodeId: formId, itemId: 'i_nope', source: { query: { collectionId: 'workshops' } } })).toMatch(/has no question/);
  });

  it('keeps the collection it reads from being removed, as a connected list does', () => {
    const { s: base, formId, questionId } = studio();
    const s = connect(base, formId, questionId, { query: { collectionId: 'workshops' } });
    expect(refusal(s, { type: 'collection.remove', collectionId: 'workshops' } as EditOperation)).toMatch(/question, “Workshop”, that takes its choices from the collection “workshops”, which the project does not have/);
  });
});

describe('the connection follows its question', () => {
  it('goes when its question is removed', () => {
    const { s: base, formId, questionId } = studio();
    let s = connect(base, formId, questionId, { query: { collectionId: 'workshops' } });
    s = run(s, { type: 'instance.listRemove', owner: home(s), nodeId: formId, prop: 'fields', itemId: questionId });
    expect((s.pages[s.site.homePageId].nodes[formId] as InstanceNode).choiceSources).toBeUndefined();
  });

  it('moves to the copy’s question when the form is duplicated', () => {
    const { s: base, formId, questionId } = studio();
    let s = connect(base, formId, questionId, { query: { collectionId: 'workshops', where: [OPEN] } });
    const r = applyOperations(s, [{ type: 'node.duplicate', owner: home(s), nodeId: formId }]);
    s = r.state;
    const copyId = r.results[0].nodeId as string;
    const copy = s.pages[s.site.homePageId].nodes[copyId] as InstanceNode;
    const question = (copy.props.fields as ListItem[]).find((f) => f.label === 'Workshop')!;
    expect(question.id).not.toBe(questionId);
    expect(Object.keys(copy.choiceSources ?? {})).toEqual([question.id]);
    expect(connectedChoices(s, copy.choiceSources![question.id]).map((o) => o.label)).toEqual(['Wheel throwing', 'Glazing']);
  });

  it('is an operation the assistant can send, described for it', () => {
    const parsed = EditOperationSchema.safeParse({ type: 'instance.setChoiceSource', owner: { kind: 'page', id: 'p' }, nodeId: 'n', itemId: 'i', source: { query: { collectionId: 'workshops', where: [OPEN] }, labelField: 'title', extras: ['Help me choose'] } });
    expect(parsed.success).toBe(true);
  });
});
