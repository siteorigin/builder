/**
 * Contact form choices from a collection (#3183): a dropdown or single-choice question can offer a
 * collection's entries (labelled by one of their fields, filtered by a query, followed by extra choices of its own),
 * worked out each time the site is generated and written into the website as plain choices, so adding, renaming or
 * filtering out an entry in Content changes the form with it.
 */
import { afterAll, describe, expect, it } from 'vitest';
import type { InstanceNode, ListItem, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { EditOperationSchema } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { EngineError } from '@engine/tree';
import { validateState } from '@pipeline/validate';
import { generateProject, pageFile } from '@generator/index';
import { GenerationCache } from '@generator/cache';
import { effectiveProps } from '@generator/checks';
import { connectedChoices, takesChoiceSources } from '@shared/form-choice-sources';
import { showsCollection } from '@engine/collection-sources';
import { planSwap } from '@engine/swap';
import { describeOps } from '@agent/report';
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
    {
      type: 'collection.create',
      collectionId: 'workshops',
      kind: 'structured',
      singularName: 'Workshop',
      hasBody: false,
      pages: { detail: true, archive: false },
      route: '/workshops/',
      fields: {
        availability: { type: 'string', label: 'Availability' },
        starts: { type: 'date', label: 'Starts' },
        open: { type: 'boolean', label: 'Bookable' }
      }
    },
    {
      type: 'entry.create',
      collectionId: 'workshops',
      entryId: 'en_wheel',
      title: 'Wheel throwing',
      slug: 'wheel',
      draft: false,
      publishedAt: '2026-01-03',
      values: { availability: 'Open', starts: '2026-02-01' }
    },
    {
      type: 'entry.create',
      collectionId: 'workshops',
      entryId: 'en_glaze',
      title: 'Glazing',
      slug: 'glazing',
      draft: false,
      publishedAt: '2026-01-02',
      values: { availability: 'Open', starts: '2026-03-01' }
    },
    {
      type: 'entry.create',
      collectionId: 'workshops',
      entryId: 'en_raku',
      title: 'Raku firing',
      slug: 'raku',
      draft: false,
      publishedAt: '2026-01-01',
      values: { availability: 'Full', starts: '2026-04-01' }
    },
    {
      type: 'entry.create',
      collectionId: 'workshops',
      entryId: 'en_kids',
      title: 'Kids club',
      slug: 'kids',
      draft: true,
      values: { availability: 'Open' }
    }
  );
  const r = applyOperations(s, [{ type: 'node.insert', owner: home(s), parentId: null, componentId: 'contact.form' }]);
  s = r.state;
  const formId = r.results[0].nodeId as string;
  const form = s.pages[s.site.homePageId].nodes[formId] as InstanceNode;
  s = run(s, {
    type: 'instance.listInsert',
    owner: home(s),
    nodeId: formId,
    prop: 'fields',
    item: { label: 'Workshop', type: 'select', required: true }
  });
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
const offered = (files: Map<string, string>, s: ProjectState, label = 'Workshop') =>
  (sentFields(files, s).find((f) => f.label === label)!.options as Array<{ id: string; label: string; value: string }>).map((o) => [
    o.label,
    o.value
  ]);

const formIssues = (s: ProjectState) => validateState(s).filter((d) => d.code === 'FORM_NO_CHOICES' || d.code === 'COLLECTION_SOURCE');

describe('a question offers a collection’s entries', () => {
  it('writes the entries its filter finds, then its extra choices, into the page as plain choices', () => {
    const { s: base, formId, questionId } = studio();
    const s = connect(base, formId, questionId, {
      query: { collectionId: 'workshops', where: [OPEN] },
      labelField: 'title',
      extras: ['Help me choose']
    });
    const files = generateProject(s);
    // Newest first, drafts and the full workshop left out; each sent as its label.
    expect(offered(files, s)).toEqual([
      ['Wheel throwing', 'Wheel throwing'],
      ['Glazing', 'Glazing'],
      ['Help me choose', 'Help me choose']
    ]);
    // Each entry's choice is known by the entry, apart from the question's own choices.
    const ids = (sentFields(files, s).find((f) => f.label === 'Workshop')!.options as Array<{ id: string }>).map((o) => o.id);
    expect(ids.slice(0, 2)).toEqual(['entry:en_wheel', 'entry:en_glaze']);
    expect(ids[2]).not.toMatch(/^entry:/);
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
    let s = connect(base, formId, questionId, {
      query: { collectionId: 'workshops', where: [OPEN], sort: [{ field: 'title', direction: 'asc' }] }
    });
    const cache = new GenerationCache();
    const page = `page:${s.site.homePageId}#clean`;
    expect(offered(generateProject(s, {}, cache), s)).toEqual([
      ['Glazing', 'Glazing'],
      ['Wheel throwing', 'Wheel throwing']
    ]);
    // Unchanged, the page comes from the cache.
    generateProject(s, {}, cache);
    expect(cache.made).not.toContain(page);
    const step = (op: EditOperation, want: string[]) => {
      s = run(s, op);
      const files = generateProject(s, {}, cache);
      expect(cache.made).toContain(page);
      expect(offered(files, s).map(([l]) => l)).toEqual(want);
      expect([...files]).toEqual([...generateProject(s)]);
    };
    step(
      {
        type: 'entry.create',
        collectionId: 'workshops',
        entryId: 'en_hand',
        title: 'Hand building',
        slug: 'hand',
        draft: false,
        values: { availability: 'Open' }
      } as EditOperation,
      ['Glazing', 'Hand building', 'Wheel throwing']
    );
    step({ type: 'entry.update', collectionId: 'workshops', entryId: 'en_glaze', title: 'Glazing basics' } as EditOperation, [
      'Glazing basics',
      'Hand building',
      'Wheel throwing'
    ]);
    step({ type: 'entry.update', collectionId: 'workshops', entryId: 'en_wheel', values: { availability: 'Full' } } as EditOperation, [
      'Glazing basics',
      'Hand building'
    ]);
  });

  it('labels each choice with the field it names, and tells entries with the same label apart', () => {
    const { s: base, formId, questionId } = studio();
    let s = connect(base, formId, questionId, {
      query: { collectionId: 'workshops', sort: [{ field: 'title', direction: 'asc' }] },
      labelField: 'field.availability'
    });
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
    // Extras taking every way of telling it apart leave it a number of its own: no two choices show or send the same.
    s = connect(base, formId, questionId, {
      query: { collectionId: 'workshops', where: [OPEN] },
      extras: ['Glazing', 'Glazing (glazing)', 'Glazing (en_glaze)']
    });
    const all = offered(generateProject(s), s);
    expect(all[1]).toEqual(['Glazing (en_glaze 2)', 'Glazing (en_glaze 2)']);
    expect(new Set(all.map(([l]) => l.toLowerCase())).size).toBe(all.length);
    expect(new Set(all.map(([, v]) => v.toLowerCase())).size).toBe(all.length);
  });

  it('keeps an extra choice’s sent value through a rename, and its own choices for when it is disconnected', () => {
    const { s: base, formId, questionId } = studio();
    let s = run(base, {
      type: 'instance.setProp',
      owner: home(base),
      nodeId: formId,
      prop: 'fields',
      itemId: questionId,
      field: 'options',
      value: ['Pottery', 'Painting']
    });
    s = connect(s, formId, questionId, { query: { collectionId: 'workshops', where: [OPEN] }, extras: ['Not sure'] });
    const extraOf = (st: ProjectState) =>
      (st.pages[st.site.homePageId].nodes[formId] as InstanceNode).choiceSources![questionId].extras![0];
    const extra = extraOf(s);
    // A query or label edit sends no extras: the saved ones stay, ID and value.
    s = connect(s, formId, questionId, { query: { collectionId: 'workshops' }, labelField: 'slug' });
    expect(extraOf(s)).toEqual(extra);
    s = connect(s, formId, questionId, { query: { collectionId: 'workshops' }, extras: [{ id: extra.id, label: 'Help me choose' }] });
    expect(extraOf(s)).toEqual({ id: extra.id, label: 'Help me choose', value: 'Not sure' });
    expect(offered(generateProject(s), s).at(-1)).toEqual(['Help me choose', 'Not sure']);
    // Each part sent alone changes only itself: the rest stays as saved.
    s = connect(s, formId, questionId, { labelField: 'title' });
    expect((s.pages[s.site.homePageId].nodes[formId] as InstanceNode).choiceSources![questionId]).toEqual({
      query: { collectionId: 'workshops' },
      labelField: 'title',
      extras: [{ id: extra.id, label: 'Help me choose', value: 'Not sure' }]
    });
    s = connect(s, formId, questionId, { extras: [] });
    expect((s.pages[s.site.homePageId].nodes[formId] as InstanceNode).choiceSources![questionId]).toEqual({
      query: { collectionId: 'workshops' },
      labelField: 'title'
    });
    s = connect(s, formId, questionId, { query: { collectionId: 'workshops', where: [OPEN] } });
    expect((s.pages[s.site.homePageId].nodes[formId] as InstanceNode).choiceSources![questionId].labelField).toBe('title');
    // Disconnected, it offers the choices it kept all along.
    s = connect(s, formId, questionId, null);
    expect((s.pages[s.site.homePageId].nodes[formId] as InstanceNode).choiceSources).toBeUndefined();
    expect(offered(generateProject(s), s)).toEqual([
      ['Pottery', 'Pottery'],
      ['Painting', 'Painting']
    ]);
  });

  it('works for a single-choice question too, rendered as radio buttons', async () => {
    const { s: base, formId, questionId } = studio();
    let s = connect(base, formId, questionId, { query: { collectionId: 'workshops', where: [OPEN] } });
    s = run(s, {
      type: 'instance.setProp',
      owner: home(s),
      nodeId: formId,
      prop: 'fields',
      itemId: questionId,
      field: 'type',
      value: 'choice'
    });
    expect(offered(generateProject(s), s).map(([l]) => l)).toEqual(['Wheel throwing', 'Glazing']);
    const html = await serverHtml(generateProject(s), 'form-choice-sources-radio-');
    expect(html).toMatch(/<input[^>]*type="radio"[^>]*value="Wheel throwing"/);
    expect(html).toMatch(/<input[^>]*type="radio"[^>]*value="Glazing"/);
    expect(html).not.toMatch(/<option value="Glazing"/);
  });

  it('lets go when its question stops offering one choice: checkboxes and text take none', () => {
    const { s: base, formId, questionId } = studio();
    let s = connect(base, formId, questionId, { query: { collectionId: 'workshops', where: [OPEN] } });
    for (const type of ['checkboxes', 'text']) {
      const next = run(s, {
        type: 'instance.setProp',
        owner: home(s),
        nodeId: formId,
        prop: 'fields',
        itemId: questionId,
        field: 'type',
        value: type
      });
      expect((next.pages[next.site.homePageId].nodes[formId] as InstanceNode).choiceSources).toBeUndefined();
      expect(
        refusal(next, {
          type: 'instance.setChoiceSource',
          owner: home(next),
          nodeId: formId,
          itemId: questionId,
          source: { query: { collectionId: 'workshops' } }
        })
      ).toMatch(/not a dropdown or a single choice question/);
    }
    // So, once a text question, removing its old collection is no longer refused, and turning it back asks again.
    s = run(
      s,
      { type: 'instance.setProp', owner: home(s), nodeId: formId, prop: 'fields', itemId: questionId, field: 'type', value: 'text' },
      { type: 'collection.remove', collectionId: 'workshops' } as EditOperation
    );
    s = run(s, {
      type: 'instance.setProp',
      owner: home(s),
      nodeId: formId,
      prop: 'fields',
      itemId: questionId,
      field: 'type',
      value: 'select'
    });
    expect((s.pages[s.site.homePageId].nodes[formId] as InstanceNode).choiceSources).toBeUndefined();
  });

  it('is what the checks read: the form’s rendered fields offer the entries', () => {
    const { s: base, formId, questionId } = studio();
    const s = connect(base, formId, questionId, { query: { collectionId: 'workshops', where: [OPEN] } });
    const node = s.pages[s.site.homePageId].nodes[formId] as InstanceNode;
    const props = effectiveProps(s, s.components[node.definitionId], node, { props: {} });
    const q = (props.fields as Array<Record<string, unknown>>).find((f) => f.id === questionId)!;
    expect(q.options).toEqual([
      { id: 'entry:en_wheel', label: 'Wheel throwing', value: 'Wheel throwing' },
      { id: 'entry:en_glaze', label: 'Glazing', value: 'Glazing' }
    ]);
  });
});

describe('a question with nothing to offer, and connections that cannot work', () => {
  it('reports a question whose query finds nothing, unless it has extra choices', () => {
    const { s: base, formId, questionId } = studio();
    // Its own typed-in choices wait unused: they never stand in for the entries.
    let s = run(base, {
      type: 'instance.setProp',
      owner: home(base),
      nodeId: formId,
      prop: 'fields',
      itemId: questionId,
      field: 'options',
      value: ['Pottery', 'Painting']
    });
    s = connect(s, formId, questionId, {
      query: { collectionId: 'workshops', where: [{ field: 'field.availability', op: 'eq', value: 'Waitlist' }] }
    });
    const [issue] = formIssues(s);
    expect(issue?.code).toBe('FORM_NO_CHOICES');
    expect(issue.site).toBe(`${formId}|fields|${questionId}`);
    expect(issue.message).toMatch(/add an extra choice, or add entries to its collection/);
    s = connect(s, formId, questionId, {
      query: { collectionId: 'workshops', where: [{ field: 'field.availability', op: 'eq', value: 'Waitlist' }] },
      extras: ['Join the waiting list']
    });
    expect(formIssues(s)).toEqual([]);
    // Without extras again, it offers the entries alone, which are something to pick.
    s = connect(s, formId, questionId, { query: { collectionId: 'workshops' }, extras: [] });
    expect((s.pages[s.site.homePageId].nodes[formId] as InstanceNode).choiceSources![questionId].extras).toBeUndefined();
    expect(formIssues(s)).toEqual([]);
  });

  it('refuses a collection, label field or filter the form cannot use', () => {
    const { s, formId, questionId } = studio();
    const set = (source: Record<string, unknown>) =>
      refusal(s, { type: 'instance.setChoiceSource', owner: home(s), nodeId: formId, itemId: questionId, source } as EditOperation);
    expect(set({ query: { collectionId: 'courses' } })).toMatch(/collection “courses”, which the project does not have/);
    expect(set({ query: { collectionId: '$current' } })).toMatch(/collection of the page it is on/);
    expect(set({ query: { collectionId: 'workshops' }, labelField: 'field.colour' })).toMatch(/do not have/);
    expect(set({ query: { collectionId: 'workshops' }, labelField: 'field.open' })).toMatch(/not text a choice can show/);
    expect(set({ query: { collectionId: 'workshops' }, labelField: 'featuredImage' })).toMatch(/not text a choice can show/);
    expect(set({ query: { collectionId: 'workshops', where: [{ field: 'field.starts', op: 'gte', value: 'today' }] } })).toMatch(/today/);
    expect(set({ query: { collectionId: 'workshops', where: [{ field: 'field.level', op: 'eq', value: 'x' }] } })).toMatch(
      /filters by "field.level", which entries of Workshops do not have/
    );
    expect(set({ query: { collectionId: 'workshops' }, labelField: 'field.colour' })).toMatch(/labels its choices with "field.colour"/);
    // A literal date compares as text does.
    const later = connect(s, formId, questionId, {
      query: { collectionId: 'workshops', where: [{ field: 'field.starts', op: 'gte', value: '2026-03-01' }] }
    });
    expect(offered(generateProject(later), later).map(([l]) => l)).toEqual(['Glazing', 'Raku firing']);
    // A date labels a choice as readers of the site read it.
    const dated = connect(s, formId, questionId, { query: { collectionId: 'workshops', where: [OPEN] }, labelField: 'field.starts' });
    const [wheel, glaze] = offered(generateProject(dated), dated).map(([l]) => l);
    expect(wheel).toMatch(/2026/);
    expect(glaze).toMatch(/2026/);
    expect(wheel).not.toBe(glaze);
    expect(wheel).not.toMatch(/^2026-/);
    expect(
      refusal(s, {
        type: 'instance.setChoiceSource',
        owner: home(s),
        nodeId: formId,
        itemId: 'i_nope',
        source: { query: { collectionId: 'workshops' } }
      })
    ).toMatch(/has no question/);
    // A question not yet connected has to be told its collection.
    expect(set({ labelField: 'title' })).toMatch(/takes no choices from a collection yet/);
    // A filter by "Today" (as typed) compares with today's date too, which a form cannot.
    expect(set({ query: { collectionId: 'workshops', where: [{ field: 'field.starts', op: 'gte', value: 'today' }] } })).toMatch(
      /compares a date with today's/
    );
  });

  it('keeps the collection it reads from being removed, as a connected list does', () => {
    const { s: base, formId, questionId } = studio();
    const s = connect(base, formId, questionId, { query: { collectionId: 'workshops' } });
    expect(refusal(s, { type: 'collection.remove', collectionId: 'workshops' } as EditOperation)).toMatch(
      /question, “Workshop”, that takes its choices from the collection “workshops”, which the project does not have/
    );
    // Disconnected in the same change, the collection can go.
    const gone = run(
      s,
      { type: 'instance.setChoiceSource', owner: home(s), nodeId: formId, itemId: questionId, source: null } as EditOperation,
      { type: 'collection.remove', collectionId: 'workshops' } as EditOperation
    );
    expect(gone.collections.workshops).toBeUndefined();
  });
});

describe('edits that change one part of a connection', () => {
  it('labels by title when another collection lacks the field the choices were labelled with', () => {
    const { s: base, formId, questionId } = studio();
    let s = run(
      base,
      {
        type: 'collection.create',
        collectionId: 'classes',
        kind: 'structured',
        singularName: 'Class',
        hasBody: false,
        pages: { detail: false, archive: false },
        fields: {}
      } as EditOperation,
      { type: 'entry.create', collectionId: 'classes', entryId: 'en_life', title: 'Life drawing', draft: false } as EditOperation
    );
    s = connect(s, formId, questionId, { query: { collectionId: 'workshops' }, labelField: 'field.availability' });
    s = connect(s, formId, questionId, { query: { collectionId: 'classes' } });
    expect((s.pages[s.site.homePageId].nodes[formId] as InstanceNode).choiceSources![questionId].labelField).toBe('title');
    expect(offered(generateProject(s), s).map(([l]) => l)).toEqual(['Life drawing']);
    // The same collection keeps its label field: a filter edit never quietly relabels what the form sends.
    const t = connect(base, formId, questionId, { query: { collectionId: 'workshops' }, labelField: 'field.availability' });
    expect(
      (
        connect(t, formId, questionId, { query: { collectionId: 'workshops', where: [] } }).pages[t.site.homePageId].nodes[
          formId
        ] as InstanceNode
      ).choiceSources![questionId].labelField
    ).toBe('field.availability');
    // Once the collection no longer has that field, an edit of the same collection's query is refused, never relabelled.
    const lost = structuredClone(t);
    delete lost.collections.workshops.settings.fields!.availability;
    expect(
      refusal(lost, {
        type: 'instance.setChoiceSource',
        owner: home(lost),
        nodeId: formId,
        itemId: questionId,
        source: { query: { collectionId: 'workshops', sort: [{ field: 'title' }] } }
      } as EditOperation)
    ).toMatch(/labels its choices with "field.availability"/);
  });

  it('repairs a query that cannot be read, keeping the label field and extra choices saved beside it', () => {
    const { s: base, formId, questionId } = studio();
    let s = structuredClone(
      connect(base, formId, questionId, { query: { collectionId: 'workshops' }, labelField: 'slug', extras: ['Not sure'] })
    );
    const saved = (s.pages[s.site.homePageId].nodes[formId] as InstanceNode).choiceSources![questionId];
    (saved as unknown as { query: unknown }).query = { collectionId: 'workshops', where: 'open' };
    const extras = saved.extras;
    // Its label or extras alone cannot be saved on a query that cannot be read.
    expect(
      refusal(s, {
        type: 'instance.setChoiceSource',
        owner: home(s),
        nodeId: formId,
        itemId: questionId,
        source: { labelField: 'title' }
      } as EditOperation)
    ).toMatch(/has a query that cannot be read/);
    s = connect(s, formId, questionId, { query: { collectionId: 'workshops', where: [OPEN] } });
    expect((s.pages[s.site.homePageId].nodes[formId] as InstanceNode).choiceSources![questionId]).toEqual({
      query: { collectionId: 'workshops', where: [OPEN] },
      labelField: 'slug',
      extras
    });
  });

  it('reports disconnecting a question whose saved query cannot be read', () => {
    const { s: base, formId, questionId } = studio();
    const s = structuredClone(connect(base, formId, questionId, { query: { collectionId: 'workshops' } }));
    (s.pages[s.site.homePageId].nodes[formId] as InstanceNode).choiceSources![questionId] = { labelField: 'title' } as never;
    const ops = [{ type: 'instance.setChoiceSource', owner: home(s), nodeId: formId, itemId: questionId, source: null } as EditOperation];
    const r = applyOperations(s, ops);
    expect(describeOps(ops, s, r.state, r.results).map((c) => c.label)).toEqual([
      expect.stringMatching(/^Gave the “Workshop” question in .* its own choices again$/)
    ]);
  });

  it('refuses to swap the form for a design that cannot take its questions’ collections, unless the loss is accepted', () => {
    const { s: base, formId, questionId } = studio();
    let s = connect(base, formId, questionId, { query: { collectionId: 'workshops' } });
    s = run(s, { type: 'component.makeUnique', owner: home(s), nodeId: formId } as EditOperation);
    const node = s.pages[s.site.homePageId].nodes[formId] as InstanceNode;
    // A copy whose code reads its choices some other way.
    s = structuredClone(s);
    const other = { ...structuredClone(s.components[node.definitionId]), id: 'proj_other', name: 'Other form' };
    other.source = other.source!.replaceAll('choicesOf', 'answersOf');
    s.components[other.id] = other;
    expect(takesChoiceSources(other)).toBe(false);
    // The Change design dialog previews the plan, so the loss is in it before anything is applied.
    expect(planSwap(s, home(s), s.pages[s.site.homePageId], node, other).dropped.map((d) => d.label)).toContain(
      'the collections its questions take their choices from'
    );
    expect(refusal(s, { type: 'instance.swapComponent', owner: home(s), nodeId: formId, definitionId: other.id } as EditOperation)).toMatch(
      /the collections its questions take their choices from/
    );
    const swapped = run(s, {
      type: 'instance.swapComponent',
      owner: home(s),
      nodeId: formId,
      definitionId: other.id,
      allowDrops: true
    } as EditOperation);
    expect((swapped.pages[swapped.site.homePageId].nodes[formId] as InstanceNode).choiceSources).toBeUndefined();
  });
});

describe('the connection follows its question', () => {
  it('goes when its question is removed, and only its own', () => {
    const { s: base, formId, questionId } = studio();
    let s = run(base, {
      type: 'instance.listInsert',
      owner: home(base),
      nodeId: formId,
      prop: 'fields',
      item: { label: 'Level', type: 'choice' }
    });
    const levelId = ((s.pages[s.site.homePageId].nodes[formId] as InstanceNode).props.fields as ListItem[]).at(-1)!.id;
    s = connect(s, formId, questionId, { query: { collectionId: 'workshops' } });
    s = connect(s, formId, levelId, { query: { collectionId: 'workshops', where: [OPEN] } });
    s = run(s, { type: 'instance.listRemove', owner: home(s), nodeId: formId, prop: 'fields', itemId: questionId });
    expect(Object.keys((s.pages[s.site.homePageId].nodes[formId] as InstanceNode).choiceSources ?? {})).toEqual([levelId]);
    expect(offered(generateProject(s), s, 'Level').map(([l]) => l)).toEqual(['Wheel throwing', 'Glazing']);
  });

  it('moves to the copy’s questions when the form is duplicated, each to its own', () => {
    const { s: base, formId, questionId } = studio();
    let s = run(base, {
      type: 'instance.listInsert',
      owner: home(base),
      nodeId: formId,
      prop: 'fields',
      item: { label: 'Level', type: 'choice' },
      index: 0
    });
    const levelId = ((s.pages[s.site.homePageId].nodes[formId] as InstanceNode).props.fields as ListItem[])[0].id;
    s = connect(s, formId, questionId, { query: { collectionId: 'workshops', where: [OPEN] } });
    s = connect(s, formId, levelId, { query: { collectionId: 'workshops' }, labelField: 'field.availability' });
    const r = applyOperations(s, [{ type: 'node.duplicate', owner: home(s), nodeId: formId }]);
    s = r.state;
    const copyId = r.results[0].nodeId as string;
    const original = s.pages[s.site.homePageId].nodes[formId] as InstanceNode;
    const copy = s.pages[s.site.homePageId].nodes[copyId] as InstanceNode;
    const byLabel = (n: InstanceNode, label: string) => (n.props.fields as ListItem[]).find((f) => f.label === label)!.id;
    expect(byLabel(copy, 'Workshop')).not.toBe(questionId);
    expect(Object.keys(original.choiceSources ?? {}).sort()).toEqual([levelId, questionId].sort());
    expect(Object.keys(copy.choiceSources ?? {}).sort()).toEqual([byLabel(copy, 'Level'), byLabel(copy, 'Workshop')].sort());
    for (const n of [original, copy]) {
      expect(connectedChoices(s, n.choiceSources![byLabel(n, 'Workshop')]).map((o) => o.label)).toEqual(['Wheel throwing', 'Glazing']);
      expect(connectedChoices(s, n.choiceSources![byLabel(n, 'Level')]).map((o) => o.label)).toEqual(['Open', 'Open (glazing)', 'Full']);
    }
  });

  it('stays with a form made unique, whose code still reads its choices the same way', () => {
    const { s: base, formId, questionId } = studio();
    let s = connect(base, formId, questionId, { query: { collectionId: 'workshops', where: [OPEN] } });
    s = run(s, { type: 'component.makeUnique', owner: home(s), nodeId: formId } as EditOperation);
    const node = s.pages[s.site.homePageId].nodes[formId] as InstanceNode;
    const copy = s.components[node.definitionId];
    expect(copy.componentId).not.toBe('contact.form');
    expect(offered(generateProject(s), s).map(([l]) => l)).toEqual(['Wheel throwing', 'Glazing']);
    // A component holding it shows a collection, so converting it to code is refused as for a connected list.
    expect(showsCollection(s, copy, node)).toBe(true);
    // Emptied by a change in Content, it is reported, as the theme's form is.
    const emptied = run(
      s,
      { type: 'entry.update', collectionId: 'workshops', entryId: 'en_wheel', values: { availability: 'Full' } } as EditOperation,
      { type: 'entry.update', collectionId: 'workshops', entryId: 'en_glaze', values: { availability: 'Full' } } as EditOperation
    );
    expect(formIssues(emptied).map((d) => [d.code, d.site])).toEqual([['FORM_NO_CHOICES', `${formId}|fields|${questionId}`]]);
    // Its question lets go of the collection when it stops being a dropdown, as the theme's form's does.
    const text = run(s, {
      type: 'instance.setProp',
      owner: home(s),
      nodeId: formId,
      prop: 'fields',
      itemId: questionId,
      field: 'type',
      value: 'text'
    });
    expect((text.pages[text.site.homePageId].nodes[formId] as InstanceNode).choiceSources).toBeUndefined();
    // Its code read however it is spaced; code that reads its choices some other way takes none.
    expect(
      takesChoiceSources({ ...copy, source: copy.source!.replace('function choicesOf(field)', 'function choicesOf (  field )') })
    ).toBe(true);
    expect(takesChoiceSources({ ...copy, source: copy.source!.replaceAll('choicesOf', 'answersOf') })).toBe(false);
    expect(takesChoiceSources({ ...copy, source: copy.source!.replace(/\bfield\??\.options\b/g, 'FIXED_CHOICES') })).toBe(false);
  });

  it('connects a question of a placement still showing the form’s own questions, copying them first', () => {
    const { s: base, formId } = studio();
    const s0 = structuredClone(base);
    const node = s0.pages[s0.site.homePageId].nodes[formId] as InstanceNode;
    delete node.props.fields;
    const defaults = (s0.components[node.definitionId].properties.fields as { default: ListItem[] }).default;
    defaults[0].type = 'select';
    const first = defaults[0].id;
    const s = connect(s0, formId, first, { query: { collectionId: 'workshops', where: [OPEN] } });
    const placed = s.pages[s.site.homePageId].nodes[formId] as InstanceNode;
    const row = (placed.props.fields as ListItem[])[0];
    expect(row.id).not.toBe(first);
    expect(Object.keys(placed.choiceSources ?? {})).toEqual([row.id]);
    expect(offered(generateProject(s), s, row.label as string).map(([l]) => l)).toEqual(['Wheel throwing', 'Glazing']);
  });

  it('is an operation the assistant can send, with a query of a closed shape, and is reported by its question', () => {
    const op = (query: Record<string, unknown>) => ({
      type: 'instance.setChoiceSource',
      owner: { kind: 'page', id: 'p' },
      nodeId: 'n',
      itemId: 'i',
      source: { query, labelField: 'title', extras: ['Help me choose'] }
    });
    expect(EditOperationSchema.safeParse(op({ collectionId: 'workshops', where: [OPEN] })).success).toBe(true);
    // A misspelt key is refused, never dropped (which would offer every entry).
    expect(EditOperationSchema.safeParse(op({ collectionId: 'workshops', wher: [OPEN] })).success).toBe(false);
    expect(EditOperationSchema.safeParse(op({ where: [OPEN] })).success).toBe(false);
    // Whatever the inspector can save, it takes: no limit, a dozen filters.
    expect(
      EditOperationSchema.safeParse(op({ collectionId: 'workshops', limit: 0, where: Array.from({ length: 12 }, () => OPEN) })).success
    ).toBe(true);
    const { s, formId, questionId } = studio();
    const ops = [
      {
        type: 'instance.setChoiceSource',
        owner: home(s),
        nodeId: formId,
        itemId: questionId,
        source: { query: { collectionId: 'workshops' } }
      } as EditOperation
    ];
    const r = applyOperations(s, ops);
    expect(describeOps(ops, s, r.state, r.results).map((c) => c.label)).toEqual([
      expect.stringMatching(/^Offered the entries of “Workshops” as the choices of the “Workshop” question in /)
    ]);
  });
});
