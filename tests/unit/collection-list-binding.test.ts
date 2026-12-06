/**
 * A placed section's list shown from a collection's list field (#2936): in a collection's entry layout, any list
 * property can read the rows of the entry's list field, each item field filled from the cell the binding's map names,
 * the rest at their defaults. The binding is checked as it is made and when the collection's cells change, and each
 * entry's page shows its own rows, with their IDs.
 */
import { afterAll, describe, expect, it } from 'vitest';
import type { AssetRecord, InstanceNode, ListItem, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { entryNeighbours, materializeTemplate } from '@generator/entry-template';
import { defaultListMap, listBindingItems, listBindingMap, listBindingProblem, nextListMap } from '@shared/entry-list-binding';
import { bindingSource } from '@engine/required';
import { requiredGap } from '@shared/required';
import { usedIcons } from '@generator/runtime-files';
import { removeRendered, serverHtml } from './generated-site';

afterAll(removeRendered);

const SERVICES: OwnerRef = { kind: 'template', id: 'services' };
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const errors = (s: ProjectState) => validateState(s).filter((d) => d.severity === 'error');

function refusal(s: ProjectState, ...ops: EditOperation[]): string {
  try {
    applyOperations(s, ops);
  } catch (e) {
    return (e as Error).message;
  }
  return '';
}

const asset = (id: string): AssetRecord => ({
  id,
  name: id,
  file: `static/assets/${id.slice(2)}-1a2b3c4d.pdf`,
  mime: 'application/pdf',
  bytes: 10,
  hash: `hash-${id}`,
  kind: 'document',
  createdAt: '2026-01-01T00:00:00.000Z'
});

/** A service's facts: named unlike any section's item fields, each kind a fact can be. */
const FACTS = {
  type: 'list',
  label: 'Facts',
  itemLabel: 'Fact',
  fields: {
    name: { type: 'string', label: 'Name', required: true },
    detail: { type: 'richtext', label: 'Detail' },
    years: { type: 'number', label: 'Years' },
    level: {
      type: 'enum',
      label: 'Level',
      options: [
        { value: 'basic', label: 'Basic care' },
        { value: 'full', label: 'Full service' }
      ]
    },
    more: { type: 'link', label: 'More' },
    answer: { type: 'string', label: 'Answer', required: true },
    reply: { type: 'richtext', label: 'Reply', required: true }
  }
};

/** Painting with two facts, plastering with one (its ID the same as one of painting's), tiling with none. */
function studio() {
  return run(
    createStarterState('business', 'Harbour Studio', false),
    { type: 'asset.add', asset: asset('d_guide') },
    {
      type: 'collection.create',
      collectionId: 'services',
      kind: 'structured',
      singularName: 'Service',
      route: '/services/',
      fields: { facts: FACTS }
    } as unknown as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'services',
      entryId: 'en_paint',
      title: 'Painting',
      draft: false,
      values: {
        facts: [
          {
            id: 'i_fee',
            name: 'Fee',
            detail: 'Fixed, *agreed* first.',
            years: 12500,
            level: 'full',
            more: 'document:d_guide',
            answer: 'Yes',
            reply: 'Yes'
          },
          { id: 'i_time', name: 'Time on site', years: 0, level: 'basic', answer: 'Two days', reply: 'Two days' }
        ]
      }
    },
    {
      type: 'entry.create',
      collectionId: 'services',
      entryId: 'en_plaster',
      title: 'Plastering',
      draft: false,
      values: { facts: [{ id: 'i_fee', name: 'Plaster fee', answer: 'By the wall', reply: 'By the wall' }] }
    },
    { type: 'entry.create', collectionId: 'services', entryId: 'en_tile', title: 'Tiling', draft: false }
  );
}

/** The studio with a section placed in the services layout, and that section's node ID. */
function placed(componentId: string, s = studio()): { s: ProjectState; id: string } {
  const r = applyOperations(s, [{ type: 'node.insert', owner: SERVICES, parentId: null, componentId }]);
  return { s: r.state, id: r.results[0].nodeId as string };
}

const bind = (id: string, prop: string, binding: unknown): EditOperation =>
  ({ type: 'node.setBinding', owner: SERVICES, nodeId: id, field: 'prop', prop, binding }) as EditOperation;
const node = (s: ProjectState, id: string) => s.collections.services.settings.template.nodes[id] as InstanceNode;
const items = (s: ProjectState, id: string, entryId: string) => {
  const c = s.collections.services;
  const tree = materializeTemplate(s, c, c.entries[entryId], entryNeighbours(s, 'services', entryId));
  return (tree.nodes[id] as InstanceNode).props.items as ListItem[];
};

describe('binding a section list to a list field', () => {
  it('fills each item field from the cell the map names, works out a map for a binding without one, and keeps it', () => {
    let { s, id } = placed('block.facts');
    // Without a map: the required label takes the first cell that every row fills, the rest their defaults.
    s = run(s, bind(id, 'items', { $entry: 'field.facts' }));
    expect(node(s, id).props.items).toEqual({ $entry: 'field.facts', fields: { label: 'name' } });
    s = run(s, bind(id, 'items', { $entry: 'field.facts', fields: { label: 'name', value: 'detail', link: 'more' } }));
    expect(node(s, id).props.items).toEqual({ $entry: 'field.facts', fields: { label: 'name', value: 'detail', link: 'more' } });
    expect(errors(s)).toEqual([]);
    // A cell added later under an item field's name does not start filling it: the stored map is the binding.
    s = run(s, {
      type: 'collection.update',
      collectionId: 'services',
      fields: { facts: { ...FACTS, fields: { ...FACTS.fields, label: { type: 'string', label: 'Label' } } } }
    } as unknown as EditOperation);
    expect(items(s, id, 'en_paint').map((i) => i.label)).toEqual(['Fee', 'Time on site']);
  });

  it('accepts the map through the operation contract, and refuses it anywhere but a list showing a list field', () => {
    expect(
      validateOperation({
        type: 'node.setBinding',
        owner: SERVICES,
        nodeId: 'n',
        field: 'prop',
        prop: 'items',
        binding: { $entry: 'field.facts', fields: { label: 'name' } }
      }).ok
    ).toBe(true);
    expect(
      validateOperation({
        type: 'node.setBinding',
        owner: SERVICES,
        nodeId: 'n',
        field: 'prop',
        prop: 'items',
        binding: { $entry: 'field.facts', fields: { label: 3 } }
      }).ok
    ).toBe(false);
    const { s, id } = placed('block.facts');
    expect(
      refusal(s, {
        type: 'node.setBinding',
        owner: SERVICES,
        nodeId: id,
        field: 'when',
        binding: { $entry: 'field.facts', fields: {} }
      } as EditOperation)
    ).toMatch(/names the cell that fills each item field/);
    const title = Object.values(s.collections.services.settings.template.nodes).find((n) => n.kind === 'text')!;
    expect(
      refusal(s, {
        type: 'node.setBinding',
        owner: SERVICES,
        nodeId: title.id,
        field: 'text',
        binding: { $entry: 'title', fields: {} }
      } as EditOperation)
    ).toMatch(/names the cell that fills each item field/);
  });

  it('refuses a map naming an item field the list lacks, a cell the rows lack or of a kind that cannot fill it, or leaving a required one unfilled', () => {
    const { s, id } = placed('block.facts');
    expect(refusal(s, bind(id, 'items', { $entry: 'field.facts', fields: { label: 'name', colour: 'name' } }))).toMatch(
      /has no item field "colour"/
    );
    expect(refusal(s, bind(id, 'items', { $entry: 'field.facts', fields: { label: 'name', value: 'price' } }))).toMatch(
      /is filled from "price", which the rows of “Facts” no longer have/
    );
    expect(refusal(s, bind(id, 'items', { $entry: 'field.facts', fields: { label: 'name', link: 'detail' } }))).toMatch(
      /cannot fill “Link”|cannot fill "Link"/
    );
    expect(refusal(s, bind(id, 'items', { $entry: 'field.facts', fields: {} }))).toMatch(
      /needs “Label” on every item, which no cell of “Facts” fills/
    );
    // A required item field filled from a cell a row may leave empty, or from one of another kind.
    expect(refusal(s, bind(id, 'items', { $entry: 'field.facts', fields: { label: 'detail' } }))).toMatch(
      /“Label” is required, but “Detail” is a richtext/
    );
    expect(refusal(s, bind(id, 'items', { $entry: 'field.facts', fields: { label: 'years' } }))).toMatch(
      /“Label” is required, but “Years” is a number/
    );
    const optional = run(studio(), {
      type: 'collection.update',
      collectionId: 'services',
      fields: {
        facts: {
          ...FACTS,
          fields: { ...FACTS.fields, name: { type: 'string', label: 'Name' }, answer: { type: 'string', label: 'Answer' } }
        }
      }
    } as unknown as EditOperation);
    const p = placed('block.facts', optional);
    expect(refusal(p.s, bind(p.id, 'items', { $entry: 'field.facts', fields: { label: 'name' } }))).toMatch(
      /“Label” is required, but “Name” can be empty/
    );
    // A list that fills itself from a collection's entries takes no rows.
    expect(
      listBindingProblem(
        FACTS as never,
        { type: 'list', label: 'Posts', itemLabel: 'Post', fields: {}, default: [], feed: 'entries' } as never,
        {}
      )
    ).toMatch(/fills itself/);
  });

  it('works out a map from the cells named as the item fields, where they fit', () => {
    const to = {
      type: 'list',
      label: 'FAQ',
      itemLabel: 'Question',
      default: [],
      fields: {
        question: { type: 'string', label: 'Question', required: true },
        answer: { type: 'string', label: 'Answer', required: true },
        level: { type: 'enum', label: 'Level', options: [{ value: 'basic', label: 'Basic' }] }
      }
    };
    // `answer` is named alike and fits; `level` offers an option the item's does not, so it is left at its default.
    expect(defaultListMap(FACTS as never, to as never)).toEqual({ question: 'name', answer: 'answer' });
  });

  it('works out a required rich text field from a rich text cell before a text one (#2178)', () => {
    const to = {
      type: 'list',
      label: 'FAQ',
      itemLabel: 'Item',
      default: [],
      fields: {
        question: { type: 'string', label: 'Heading', required: true },
        answer: { type: 'richtext', label: 'Content', required: true }
      }
    };
    const facts = (body: string) => ({
      ...FACTS,
      fields: { question: { type: 'string', label: 'Question', required: true }, body: { type: body, label: 'Body', required: true } }
    });
    expect(defaultListMap(facts('richtext') as never, to as never)).toEqual({ question: 'question', answer: 'body' });
    expect(nextListMap(facts('richtext') as never, to as never, {}, 'question', 'question')).toEqual({
      question: 'question',
      answer: 'body'
    });
    // With text alone, text fills it.
    expect(defaultListMap(facts('string') as never, to as never).answer).toBe('question');
  });

  it('mends a map with two broken pairs from either choice, and fills a list of page cards or a required list only as it can', () => {
    const to = {
      type: 'list',
      label: 'FAQ',
      itemLabel: 'Question',
      default: [],
      fields: {
        question: { type: 'string', label: 'Question', required: true },
        answer: { type: 'string', label: 'Answer', required: true },
        note: { type: 'string', label: 'Note' }
      }
    };
    // Both required pairs name cells since removed, and one item field the list no longer has.
    const broken = { question: 'gone', answer: 'lost', colour: 'name', note: 'level' };
    expect(nextListMap(FACTS as never, to as never, broken, 'question', 'answer')).toEqual({
      question: 'answer',
      answer: 'name',
      note: 'level'
    });
    expect(listBindingProblem(FACTS as never, to as never, nextListMap(FACTS as never, to as never, broken, 'note', ''))).toBeNull();
    // A Page list's cards take rows; a list that fills itself does not.
    const p = placed('content.pages');
    const s = run(p.s, bind(p.id, 'items', { $entry: 'field.facts', fields: { title: 'name', pageLink: 'more' } }));
    expect(errors(s)).toEqual([]);
    expect(items(s, p.id, 'en_paint').map((i) => i.title)).toEqual(['Fee', 'Time on site']);
    // A list that must have items takes no list field, which an entry may leave without rows.
    expect(listBindingProblem(FACTS as never, { ...to, required: true } as never, { question: 'name', answer: 'answer' })).toMatch(
      /can have no rows, so it cannot fill it/
    );
    // A map damaged by hand keeps its good pairs when mended.
    expect(listBindingMap(FACTS as never, to as never, { fields: { question: 'answer', note: 'level', answer: 42 } })).toEqual({
      question: 'answer',
      note: 'level'
    });
  });

  it('judges a required item field by the cell its map names, and bundles an icon a choice names', () => {
    const p = placed('block.facts');
    const s = run(p.s, bind(p.id, 'items', { $entry: 'field.facts', fields: { label: 'name' } }));
    const to = s.components[node(s, p.id).definitionId].properties.items;
    const source = bindingSource(s, SERVICES, node(s, p.id), node(s, p.id).props.items, to);
    expect(source?.type === 'list' && Object.keys(source.fields)).toEqual(['label']);
    expect(requiredGap(source!, to)).toBeNull();
    const camp = run(studio(), {
      type: 'collection.update',
      collectionId: 'services',
      fields: {
        facts: {
          ...FACTS,
          fields: { ...FACTS.fields, kind: { type: 'enum', label: 'Kind', options: [{ value: 'tent', label: 'Camping' }] } }
        }
      }
    } as unknown as EditOperation);
    expect(usedIcons(studio())).not.toContain('tent');
    expect(usedIcons(camp)).toContain('tent');
  });

  it("hands an icon a choice's value, and text its words", () => {
    const to = {
      type: 'list',
      label: 'Steps',
      itemLabel: 'Step',
      default: [],
      fields: { icon: { type: 'icon', label: 'Icon', default: 'star' }, title: { type: 'string', label: 'Title', default: '' } }
    };
    const field = { ...FACTS, fields: { kind: { type: 'enum', label: 'Kind', options: [{ value: 'phone', label: 'Telephone' }] } } };
    expect(listBindingItems(field as never, to as never, { icon: 'kind', title: 'kind' }, [{ id: 'i_a', kind: 'phone' }], String)).toEqual([
      { id: 'i_a', icon: 'phone', title: 'Telephone' }
    ]);
  });
});

describe('an entry page showing a list field through a section', () => {
  function bound() {
    const p = placed('block.facts');
    const s = run(p.s, bind(p.id, 'items', { $entry: 'field.facts', fields: { label: 'name', value: 'years', link: 'more' } }), {
      type: 'node.setBinding',
      owner: SERVICES,
      nodeId: p.id,
      field: 'when',
      binding: { $entry: 'field.facts' }
    });
    return { s, id: p.id };
  }

  it('shows each entry its own rows, in order and with their IDs, each item field read for its kind and the rest at their defaults', () => {
    const { s, id } = bound();
    expect(errors(s)).toEqual([]);
    expect(items(s, id, 'en_paint')).toEqual([
      { id: 'i_fee', label: 'Fee', value: '12,500', link: { type: 'document', target: 'd_guide' } },
      { id: 'i_time', label: 'Time on site', value: '0', link: { type: 'none', target: '' } }
    ]);
    expect(items(s, id, 'en_plaster')).toEqual([{ id: 'i_fee', label: 'Plaster fee', value: '0', link: { type: 'none', target: '' } }]);
    expect(items(s, id, 'en_tile')).toEqual([]);
    // The layout itself still holds the binding: one entry's page never changes another's.
    expect(node(s, id).props.items).toEqual({ $entry: 'field.facts', fields: { label: 'name', value: 'years', link: 'more' } });
  });

  it('shows a choice by its words and rich text as text, and an unfilled item field with sample words as nothing', () => {
    const { s, id } = placed('block.facts');
    const t = run(s, bind(id, 'items', { $entry: 'field.facts', fields: { label: 'name', value: 'level' } }));
    expect(items(t, id, 'en_paint').map((i) => [i.value, i.link])).toEqual([
      ['Full service', { type: 'none', target: '' }],
      ['Basic care', { type: 'none', target: '' }]
    ]);
    const r = run(s, bind(id, 'items', { $entry: 'field.facts', fields: { label: 'name', value: 'detail' } }));
    expect(items(r, id, 'en_paint')[0].value).toBe('Fixed, agreed first.');
    // "Value" is a Key facts item's sample words: left unfilled, it shows nothing rather than "Value" on every row.
    const u = run(s, bind(id, 'items', { $entry: 'field.facts', fields: { label: 'name' } }));
    expect(items(u, id, 'en_paint').map((i) => i.value)).toEqual(['', '']);
    // A default that is no sample (a download's format) shows on every row.
    const d = placed('block.download');
    const files = run(d.s, bind(d.id, 'files', { $entry: 'field.facts', fields: { title: 'name' } }));
    const c = files.collections.services;
    const tree = materializeTemplate(files, c, c.entries.en_paint, entryNeighbours(files, 'services', 'en_paint'));
    expect(((tree.nodes[d.id] as InstanceNode).props.files as ListItem[]).map((i) => [i.title, i.format])).toEqual([
      ['Fee', 'PDF'],
      ['Time on site', 'PDF']
    ]);
  });

  it('writes each entry its own rows in the website, and leaves the section out on an entry without any', async () => {
    const p = placed('faq.list');
    // An FAQ's answer is formatted text the item must have: filled from a cell of that kind every row fills.
    const s = run(p.s, bind(p.id, 'items', { $entry: 'field.facts', fields: { question: 'name', answer: 'reply' } }), {
      type: 'node.setBinding',
      owner: SERVICES,
      nodeId: p.id,
      field: 'when',
      binding: { $entry: 'field.facts' }
    });
    expect(errors(s)).toEqual([]);
    // Text every row fills stands for the drawer's required rich text: each row's is a paragraph of its words (#2178).
    expect(items(s, p.id, 'en_paint').map((i) => i.answer)).toEqual([
      [{ type: 'p', spans: [{ text: 'Yes' }] }],
      [{ type: 'p', spans: [{ text: 'Two days' }] }]
    ]);
    // Text a row may leave empty does not.
    const loose = run(studio(), {
      type: 'collection.update',
      collectionId: 'services',
      fields: { facts: { ...FACTS, fields: { ...FACTS.fields, answer: { type: 'string', label: 'Answer' } } } }
    } as unknown as EditOperation);
    const q = placed('faq.list', loose);
    expect(refusal(q.s, bind(q.id, 'items', { $entry: 'field.facts', fields: { question: 'name', answer: 'answer' } }))).toMatch(
      /“Content” is required, but “Answer” can be empty/
    );
    expect(refusal(q.s, bind(q.id, 'items', { $entry: 'field.facts', fields: { question: 'name', answer: 'years' } }))).toMatch(
      /“Content” of “Items” is filled from a cell of “Facts” that cannot fill it/
    );
    // A choice always has a value, yet is neither text nor rich text: refused for a required one.
    expect(
      listBindingProblem(FACTS as never, q.s.components[node(q.s, q.id).definitionId].properties.items, {
        question: 'name',
        answer: 'level'
      })
    ).toMatch(/“Content” is required, but “Level” is a enum/);
    const files = generateProject(publishedState(s));
    const paint = await serverHtml(files, 'entry-list-binding-', 'src/routes/services/painting/+page.svelte');
    const HEADING = 'What clients ask before we start';
    expect(paint).toContain(HEADING);
    expect(paint).toContain('Time on site');
    expect(paint).toContain('Two days');
    expect(paint.indexOf('Fee')).toBeGreaterThan(-1);
    expect(paint.indexOf('Fee')).toBeLessThan(paint.indexOf('Time on site'));
    expect(paint).not.toContain('Plaster fee');
    const plaster = await serverHtml(files, 'entry-list-binding-', 'src/routes/services/plastering/+page.svelte');
    expect(plaster).toContain(HEADING);
    expect(plaster).toContain('Plaster fee');
    expect(plaster).toContain('By the wall');
    expect(plaster).not.toContain('Time on site');
    const tile = await serverHtml(files, 'entry-list-binding-', 'src/routes/services/tiling/+page.svelte');
    // The presence condition leaves the whole section out, its heading too, not just its items.
    expect(tile).not.toContain(HEADING);
    expect(tile).not.toContain('Plaster fee');
    expect(tile).not.toContain('What happens at a consultation visit?');
    expect(tile).not.toContain('Question?');
  });
});

describe('the collection changing a cell a section shows', () => {
  const update = (fields: Record<string, unknown>): EditOperation =>
    ({ type: 'collection.update', collectionId: 'services', fields: { facts: { ...FACTS, fields } } }) as unknown as EditOperation;

  it('refuses removing or retyping a cell an item field is filled from, leaving every row as it was, and allows the rest', () => {
    const p = placed('block.facts');
    const s = run(p.s, bind(p.id, 'items', { $entry: 'field.facts', fields: { label: 'name', value: 'detail' } }));
    const { detail: _detail, ...withoutDetail } = FACTS.fields;
    expect(refusal(s, update(withoutDetail))).toMatch(
      /shows Detail of Facts as “Value”\. Fill it from another cell, or unbind it in the layout, before removing it/
    );
    expect(refusal(s, update({ ...FACTS.fields, detail: { type: 'string', label: 'Detail' } }))).toMatch(/before changing its kind/);
    // Removed and brought back in one batch: refused at the removal, so no row loses its value.
    expect(refusal(s, update(withoutDetail), update(FACTS.fields))).toMatch(/before removing it/);
    expect(s.collections.services.entries.en_paint.values.facts).toEqual(studio().collections.services.entries.en_paint.values.facts);
    // Nor may a cell filling a required item field stop being required, even if put back later in the batch.
    expect(refusal(s, update({ ...FACTS.fields, name: { type: 'string', label: 'Name' } }), update(FACTS.fields))).toMatch(
      /before changing it so: “Label” is required/
    );
    // A cell no item field reads goes freely, and every row keeps the rest. (The default layout's own block for the
    // list repeats every cell, so it goes first: nothing else in the layout reads "years".)
    const { years: _years, ...withoutYears } = FACTS.fields;
    const block = Object.values(s.collections.services.settings.template.nodes).find(
      (n) => (n as { when?: unknown }).when && JSON.stringify((n as { when?: unknown }).when) === JSON.stringify({ $entry: 'field.facts' })
    )!;
    const t = run(s, { type: 'node.remove', owner: SERVICES, nodeId: block.id }, update(withoutYears));
    expect((t.collections.services.entries.en_paint.values.facts as ListItem[]).map((r) => r.name)).toEqual(['Fee', 'Time on site']);
    expect(errors(t)).toEqual([]);
  });

  it('reports a binding whose cell was removed or retyped by hand, and shows no row half filled meanwhile', () => {
    const p = placed('block.facts');
    const s = run(p.s, bind(p.id, 'items', { $entry: 'field.facts', fields: { label: 'name', value: 'detail' } }));
    const gone = structuredClone(s);
    const facts = gone.collections.services.settings.fields.facts as { fields: Record<string, unknown> };
    delete facts.fields.detail;
    expect(
      validateState(gone).some(
        (d) => d.nodeId === p.id && /is filled from "detail", which the rows of “Facts” no longer have/.test(d.message)
      )
    ).toBe(true);
    expect(items(gone, p.id, 'en_paint')).toEqual([]);
    const retyped = structuredClone(s);
    (retyped.collections.services.settings.fields.facts as { fields: Record<string, unknown> }).fields.detail = {
      type: 'image',
      label: 'Detail',
      default: { assetId: null, alt: '' }
    };
    expect(validateState(retyped).some((d) => d.nodeId === p.id && d.severity === 'error' && /cannot fill it/.test(d.message))).toBe(true);
    expect(items(retyped, p.id, 'en_paint')).toEqual([]);
    // A map damaged on disk, or a binding with something else beside it, is reported rather than read as no map.
    const damaged = structuredClone(s);
    damaged.collections.services.settings.template.nodes[p.id] = {
      ...node(s, p.id),
      props: { ...node(s, p.id).props, items: { $entry: 'field.facts', fields: { label: 'name', value: 42 } } }
    } as InstanceNode;
    expect(validateState(damaged).some((d) => d.nodeId === p.id && /in a form that cannot be read/.test(d.message))).toBe(true);
    const extra = structuredClone(s);
    extra.collections.services.settings.template.nodes[p.id] = {
      ...node(s, p.id),
      props: { ...node(s, p.id).props, items: { $entry: 'field.facts', fields: { label: 'name' }, field: 'x' } }
    } as InstanceNode;
    expect(validateState(extra).some((d) => d.nodeId === p.id && /together with something else/.test(d.message))).toBe(true);
    expect(items(extra, p.id, 'en_paint')).toEqual([]);
    expect(items(damaged, p.id, 'en_paint')).toEqual([]);
    // A map on a binding that reads no list field is reported too.
    const stray = structuredClone(s);
    const title = Object.values(stray.collections.services.settings.template.nodes).find((n) => n.kind === 'text')! as unknown as {
      text: unknown;
    };
    title.text = { $entry: 'title', fields: { label: 'name' } };
    expect(validateState(stray).some((d) => /which is no list field/.test(d.message))).toBe(true);
  });
});
