/**
 * Repeating a list field in a collection's layout (#2937): a repeat over `{ $entry: 'field.<name>' }` shows the rows
 * of the entry a layout is shown for, its elements reading each row's cells as `{ $item: cell }`. Only a collection's
 * layout has one, only over a list field, and only reading cells the field has; each entry's page writes its own rows,
 * and none at all for an entry with none. A record's default layout shows a list field without being wired by hand.
 */
import { afterAll, describe, expect, it } from 'vitest';
import type { AssetRecord, GraphNode, ListFieldSchema, OwnerRef, ProjectState, RepeatNode } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { isDefaultLayout } from '@engine/collection-layouts';
import { loopProblem } from '@engine/collection-sources';
import { generateProject } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { materializeTemplate } from '@generator/entry-template';
import { insertOps, specPlace } from '@shared/insert-at';
import { insertSelection } from '@shared/insert-ops';
import { removeRendered, serverHtml } from './generated-site';

afterAll(removeRendered);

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

const asset = (id: string, kind: 'image' | 'document'): AssetRecord => ({
  id,
  name: id,
  file: `static/assets/${id.slice(2)}-1a2b3c4d.${kind === 'image' ? 'jpg' : 'pdf'}`,
  mime: kind === 'image' ? 'image/jpeg' : 'application/pdf',
  bytes: 10,
  hash: `hash-${id}`,
  kind,
  ...(kind === 'image' ? { width: 1200, height: 800, altSuggestion: 'A freshly painted room' } : {}),
  createdAt: '2026-01-01T00:00:00.000Z'
});

const FAQ = {
  type: 'list',
  label: 'Questions',
  itemLabel: 'Question',
  titleField: 'question',
  fields: {
    question: { type: 'string', label: 'Question', required: true },
    answer: { type: 'richtext', label: 'Answer' },
    level: {
      type: 'enum',
      label: 'Level',
      options: [
        { value: 'basic', label: 'Basic level' },
        { value: 'advanced', label: 'Advanced level' }
      ]
    },
    free: { type: 'boolean', label: 'Free' },
    photo: { type: 'image', label: 'Photo' },
    guide: { type: 'link', label: 'Guide' },
    clip: { type: 'audio', label: 'Clip' }
  }
};

const SERVICES: OwnerRef = { kind: 'template', id: 'services' };

/** Services with a list of questions: painting answers two, sanding one (with the same row ID), plastering none. */
function studio(): ProjectState {
  return run(
    createStarterState('business', 'Harbour Studio', false),
    { type: 'asset.add', asset: asset('a_room', 'image') },
    { type: 'asset.add', asset: asset('d_guide', 'document') },
    {
      type: 'collection.create',
      collectionId: 'services',
      kind: 'structured',
      singularName: 'Service',
      route: '/services/',
      fields: { faqs: FAQ, note: { type: 'string', label: 'Note' } }
    } as unknown as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'services',
      entryId: 'en_paint',
      title: 'Painting',
      draft: false,
      values: {
        faqs: [
          {
            id: 'i_cost',
            question: 'What does painting cost?',
            answer: 'It depends on the size.',
            level: 'basic',
            free: true,
            photo: 'a_room',
            guide: 'document:d_guide',
            clip: { url: 'https://example.com/a.mp3' }
          },
          { id: 'i_time', question: 'How long does painting take?', level: 'advanced' }
        ]
      }
    } as unknown as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'services',
      entryId: 'en_sand',
      title: 'Sanding',
      draft: false,
      values: { faqs: [{ id: 'i_cost', question: 'Is sanding dusty?', level: 'advanced' }] }
    } as unknown as EditOperation,
    { type: 'entry.create', collectionId: 'services', entryId: 'en_plaster', title: 'Plastering', draft: false }
  );
}

/** The layout made the author's own: a section added to it holding a repeat over the questions, its elements reading each row. */
function withRepeat(s: ProjectState = studio()) {
  const r = applyOperations(s, [{ type: 'node.insert', owner: SERVICES, parentId: null, primitive: 'container' }]);
  const section = r.results[0].nodeId as string;
  const ins = applyOperations(r.state, [
    { type: 'node.insert', owner: SERVICES, parentId: section, primitive: 'repeat', entryList: 'field.faqs' }
  ]);
  const repeat = ins.results[0].nodeId as string;
  const kids = applyOperations(ins.state, [
    { type: 'node.insert', owner: SERVICES, parentId: repeat, primitive: 'heading' },
    { type: 'node.insert', owner: SERVICES, parentId: repeat, primitive: 'paragraph' },
    { type: 'node.insert', owner: SERVICES, parentId: repeat, primitive: 'richtext' },
    { type: 'node.insert', owner: SERVICES, parentId: repeat, primitive: 'image' },
    { type: 'node.insert', owner: SERVICES, parentId: repeat, primitive: 'button' },
    { type: 'node.insert', owner: SERVICES, parentId: repeat, componentId: 'block.audio' },
    { type: 'node.insert', owner: SERVICES, parentId: repeat, primitive: 'paragraph' }
  ]);
  const [heading, level, answer, image, button, player, free] = kids.results.map((x) => x.nodeId as string);
  const bind = (nodeId: string, field: string, cell: string, extra: Record<string, unknown> = {}): EditOperation =>
    ({ type: 'node.setBinding', owner: SERVICES, nodeId, field, binding: { $item: cell }, ...extra }) as EditOperation;
  const state = run(
    kids.state,
    bind(heading, 'text', 'question'),
    bind(level, 'text', 'level'),
    bind(answer, 'text', 'answer'),
    bind(answer, 'when', 'answer'),
    bind(image, 'image', 'photo'),
    bind(image, 'when', 'photo'),
    bind(button, 'link', 'guide'),
    bind(button, 'when', 'guide'),
    bind(player, 'prop', 'clip', { prop: 'audio' }),
    { type: 'node.setContent', owner: SERVICES, nodeId: free, field: 'text', value: 'No charge for this one' },
    bind(free, 'when', 'free', { eq: true })
  );
  return { state, section, repeat, heading, level, answer, image, button, player, free };
}

const page = (files: Map<string, string>, slug: string) =>
  serverHtml(files, 'entry-list-repeat-', `src/routes/services/${slug}/+page.svelte`);

describe('a repeat over an entry’s list field', () => {
  it('is inserted and configured in a collection’s layout, its elements showing each row’s cells', () => {
    const { state, repeat } = withRepeat();
    expect((state.collections.services.settings.template.nodes[repeat] as RepeatNode).list).toEqual({ $entry: 'field.faqs' });
    expect(errors(state)).toEqual([]);
    // A repeat over a query in the same layout can be turned into one over the list, and back.
    const q = applyOperations(state, [
      { type: 'node.insert', owner: SERVICES, parentId: null, primitive: 'repeat', query: { collectionId: 'services' } }
    ]);
    const loop = q.results[0].nodeId as string;
    const turned = run(q.state, { type: 'node.setRepeatSource', owner: SERVICES, nodeId: loop, source: { $entry: 'field.faqs' } });
    expect((turned.collections.services.settings.template.nodes[loop] as RepeatNode).list).toEqual({ $entry: 'field.faqs' });
    expect(errors(turned)).toEqual([]);
    const back = run(turned, {
      type: 'node.setRepeatSource',
      owner: SERVICES,
      nodeId: loop,
      source: { $query: { collectionId: 'services' } }
    });
    expect((back.collections.services.settings.template.nodes[loop] as RepeatNode).list).toEqual({ $query: { collectionId: 'services' } });
    // One whose rows' elements read a cell the entries do not have is refused, and the repeat keeps its list.
    expect(
      refusal(state, { type: 'node.setRepeatSource', owner: SERVICES, nodeId: repeat, source: { $query: { collectionId: 'services' } } })
    ).toMatch(/do not have/);
  });

  it('refuses a field that is not a list, one the entries lack, mixed sources, and any place but a collection’s layout', () => {
    const { state, repeat } = withRepeat();
    const setSource = (source: Record<string, unknown>, owner = SERVICES, nodeId = repeat) =>
      refusal(state, { type: 'node.setRepeatSource', owner, nodeId, source } as unknown as EditOperation);
    expect(setSource({ $entry: 'field.note' })).toMatch(/repeats “Note”, which is not a list field/);
    expect(setSource({ $entry: 'field.nothing' })).toMatch(/repeats "field.nothing", which entries of .* do not have/);
    expect(setSource({ $entry: 'title' })).toMatch(/do not have/);
    expect(setSource({ $entry: 'field.faqs', $archive: true })).toMatch(/one of them/);
    const home: OwnerRef = { kind: 'page', id: state.site.homePageId };
    expect(refusal(state, { type: 'node.insert', owner: home, parentId: null, primitive: 'repeat', entryList: 'field.faqs' })).toMatch(
      /only a collection's layout has/
    );
    // Nor in its archive layout, whose entries are many.
    const archive: OwnerRef = { kind: 'archive', id: 'services' };
    const node = { id: 'n_arch', kind: 'repeat', list: { $entry: 'field.faqs' }, children: [] } as unknown as RepeatNode;
    expect(loopProblem(state, archive, { rootIds: [node.id], nodes: { [node.id]: node } }, node)).toMatch(/only a collection's layout has/);
    expect(
      refusal(state, { type: 'node.insert', owner: SERVICES, parentId: null, primitive: 'repeat', entryList: 'field.faqs', archive: true })
    ).toMatch(/one of them/);
    // Written by hand on a page, it is reported.
    const hand = structuredClone(state);
    const pageTree = hand.pages[hand.site.homePageId];
    const id = 'n_handrepeat';
    pageTree.nodes[id] = { id, kind: 'repeat', list: { $entry: 'field.faqs' }, children: [] } as unknown as GraphNode;
    pageTree.rootIds.push(id);
    expect(errors(hand).some((d) => d.nodeId === id)).toBe(true);
  });

  it('refuses a repeat inside it or around it', () => {
    const { state, repeat, section } = withRepeat();
    expect(
      refusal(state, { type: 'node.insert', owner: SERVICES, parentId: repeat, primitive: 'repeat', entryList: 'field.faqs' })
    ).toMatch(/another list/);
    expect(
      refusal(state, { type: 'node.insert', owner: SERVICES, parentId: repeat, primitive: 'repeat', query: { collectionId: 'services' } })
    ).toMatch(/another list/);
    // A loop placed around it.
    const hand = structuredClone(state);
    const nodes = hand.collections.services.settings.template.nodes;
    nodes.n_outer = { id: 'n_outer', kind: 'repeat', list: { $entry: 'field.faqs' }, children: [section] } as unknown as GraphNode;
    hand.collections.services.settings.template.rootIds = ['n_outer'];
    expect(errors(hand).some((d) => /holds another list inside it|inside another list/.test(d.message))).toBe(true);
  });

  it('refuses binding a cell the rows lack, of a kind the place cannot show, or compared with a value of another kind', () => {
    const { state, heading, image } = withRepeat();
    const bind = (nodeId: string, field: string, cell: string, extra: Record<string, unknown> = {}) =>
      refusal(state, { type: 'node.setBinding', owner: SERVICES, nodeId, field, binding: { $item: cell }, ...extra } as EditOperation);
    expect(bind(heading, 'text', 'title')).toMatch(/Rows of “Questions” have no field "title"/);
    expect(bind(heading, 'text', 'photo')).toMatch(/cannot be shown as the text/);
    expect(bind(image, 'image', 'question')).toMatch(/cannot be shown as the image/);
    expect(bind(heading, 'when', 'free', { eq: 'yes' })).toMatch(/compares a yes\/no/);
    expect(bind(heading, 'unless', 'level', { ne: 'expert' })).toMatch(/not one of its options/);
    expect(bind(heading, 'when', 'photo', { ne: 'x' })).toMatch(/can only be tested for being set/);
    expect(bind(heading, 'when', 'level', { eq: 'basic' })).toBe('');
    // Written by hand, the same is reported.
    const hand = structuredClone(state);
    (hand.collections.services.settings.template.nodes[heading] as unknown as { text: unknown }).text = { $item: 'missing' };
    expect(errors(hand).some((d) => d.nodeId === heading && d.message.includes('rows of “Questions” do not have'))).toBe(true);
  });

  it('refuses a change of cells that leaves an element reading one the rows no longer have', () => {
    const { state } = withRepeat();
    const { photo: _photo, ...fields } = FAQ.fields;
    void _photo;
    expect(
      refusal(state, {
        type: 'collection.update',
        collectionId: 'services',
        fields: { faqs: { ...FAQ, fields }, note: { type: 'string', label: 'Note' } }
      } as unknown as EditOperation)
    ).toMatch(/photo/i);
  });

  it('writes each entry’s own rows in order, and nothing for an entry with none', async () => {
    const { state, repeat, section } = withRepeat();
    const files = generateProject(publishedState(state));
    const paint = await page(files, 'painting');
    expect(paint.indexOf('What does painting cost?')).toBeGreaterThan(-1);
    expect(paint.indexOf('What does painting cost?')).toBeLessThan(paint.indexOf('How long does painting take?'));
    expect(paint).not.toContain('Is sanding dusty?');
    // A choice shows its option's label; rich text its blocks; a picture its responsive source; a document its file.
    expect(paint).toContain('Basic level');
    expect(paint).toContain('It depends on the size.');
    expect(paint).toMatch(/<img[^>]+(srcset|src)="[^"]*room/);
    expect(paint).toMatch(/href="\/assets\/guide-1a2b3c4d\.pdf"/);
    expect(paint).toContain('https://example.com/a.mp3');
    // A row's condition is decided for each row: only the free one says so, and only a link that goes somewhere shows.
    expect(paint.match(/No charge for this one/g)?.length).toBe(1);
    // (The default layout's own block for the list shows the guide too, as a secondary button.)
    expect(paint.match(/href="\/assets\/guide-1a2b3c4d\.pdf" download="d_guide\.pdf" class="so-btn so-btn--primary/g)?.length).toBe(1);
    const sand = await page(files, 'sanding');
    expect(sand).toContain('Is sanding dusty?');
    expect(sand).not.toContain('What does painting cost?');
    expect(sand).not.toContain('No charge for this one');
    const plaster = await page(files, 'plastering');
    expect(plaster).not.toContain('No charge for this one');
    expect(plaster).not.toMatch(/painting cost|sanding dusty|Basic level/i);
    // The entry with no rows has the repeat left out of its page altogether, and the template is unchanged.
    const c = state.collections.services;
    const before = JSON.stringify(c.settings.template);
    const empty = materializeTemplate(state, c, c.entries.en_plaster, {});
    expect((empty.nodes[section] as { children: string[] }).children).not.toContain(repeat);
    expect((materializeTemplate(state, c, c.entries.en_paint, {}).nodes[section] as { children: string[] }).children).toContain(repeat);
    expect(JSON.stringify(c.settings.template)).toBe(before);
  });

  it('is inserted from the Insert panel as a headed list of the entry’s rows, like the default layout’s', () => {
    const s = studio();
    const root = s.collections.services.settings.template.rootIds[0];
    const spec = { primitive: 'stack' as const, rows: { field: 'field.faqs', list: FAQ as unknown as ListFieldSchema } };
    const ops = insertOps({ owner: SERVICES, parentId: root }, spec, 'element', 'n_faqs');
    const after = run(s, ...ops);
    const nodes = after.collections.services.settings.template.nodes;
    const at = (id: string) => nodes[id] as unknown as Record<string, unknown> & { children: string[] };
    // A block named for the list, inside the place it was asked for, shown only on an entry with rows.
    const block = at('n_faqs');
    expect((nodes[root] as { children: string[] }).children).toContain('n_faqs');
    expect(block).toMatchObject({ name: 'Questions', when: { $entry: 'field.faqs' } });
    // Its heading names the list; then a `ul` repeating the rows as `li`s.
    const [heading, list] = block.children.map(at);
    expect(heading).toMatchObject({ kind: 'text', tag: 'h2', text: 'Questions' });
    expect(list).toMatchObject({ tag: 'ul' });
    const repeat = at(list.children[0]) as unknown as RepeatNode;
    expect(repeat.list).toEqual({ $entry: 'field.faqs' });
    const row = at(repeat.children[0]);
    expect(row).toMatchObject({ tag: 'li', name: 'Question' });
    // Each row: its title as its heading, then the rest of its cells (a recording only with a player to play it).
    const cells = row.children.map(at);
    expect(cells[0]).toMatchObject({ kind: 'text', tag: 'h3', text: { $item: 'question' }, when: { $item: 'question' } });
    expect(cells.map((c) => c.when)).toEqual(['question', 'answer', 'level', 'free', 'photo', 'guide'].map((cell) => ({ $item: cell })));
    expect(errors(after)).toEqual([]);
    // The next element inserted goes in every row.
    expect(insertSelection(ops, 'n_faqs')).toBe(row.id);
    const c = after.collections.services;
    expect((materializeTemplate(after, c, c.entries.en_plaster, {}).nodes[root] as { children: string[] }).children).not.toContain(
      'n_faqs'
    );
    expect((materializeTemplate(after, c, c.entries.en_paint, {}).nodes[root] as { children: string[] }).children).toContain('n_faqs');
    // With the theme's player, a recording plays in it, titled with the cell's name rather than the theme's sample.
    const played = insertOps(
      { owner: SERVICES, parentId: root },
      { ...spec, rows: { ...spec.rows, player: { componentId: 'block.audio', title: true, artist: true } } },
      'element'
    );
    expect(played).toContainEqual(
      expect.objectContaining({ type: 'node.insert', componentId: 'block.audio', props: { title: 'Clip', artist: '' } })
    );
    expect(played).toContainEqual(
      expect.objectContaining({ type: 'node.setBinding', field: 'prop', prop: 'audio', binding: { $item: 'clip' } })
    );
  });

  it('lays a list of single values out as plain rows, and a list of pictures as pictures', () => {
    const s = run(studio(), {
      type: 'collection.update',
      collectionId: 'services',
      fields: {
        faqs: FAQ,
        note: { type: 'string', label: 'Note' },
        times: { type: 'list', label: 'Times', titleField: 'value', fields: { value: { type: 'string', label: 'Value' } } },
        shots: { type: 'list', label: 'Shots', fields: { shot: { type: 'image', label: 'Shot' } } }
      }
    } as unknown as EditOperation);
    const fields = s.collections.services.settings.fields as Record<string, ListFieldSchema>;
    const root = s.collections.services.settings.template.rootIds[0];
    const rowOf = (field: string, id: string) => {
      const after = run(
        s,
        ...insertOps(
          { owner: SERVICES, parentId: root },
          { primitive: 'stack', rows: { field: `field.${field}`, list: fields[field] } },
          'element',
          id
        )
      );
      const nodes = after.collections.services.settings.template.nodes as Record<string, GraphNode & { children?: string[] }>;
      const repeat = Object.values(nodes).find(
        (n) =>
          n.kind === 'repeat' &&
          (n as RepeatNode).list &&
          (n as RepeatNode & { list: { $entry?: string } }).list.$entry === `field.${field}`
      )!;
      expect(errors(after)).toEqual([]);
      return (nodes[repeat.children![0]].children ?? []).map((id) => nodes[id] as unknown as Record<string, unknown>);
    };
    // A value alone is the row's text at body size, never a heading, even when the list names it its title.
    expect(rowOf('times', 'n_times')).toEqual([expect.objectContaining({ kind: 'text', tag: 'p', text: { $item: 'value' } })]);
    expect(rowOf('shots', 'n_shots')).toEqual([
      expect.objectContaining({ kind: 'image', image: { $item: 'shot' }, when: { $item: 'shot' } })
    ]);
  });

  it('starts a list on a layout’s top level in the page’s gutter and reading column, with only the site’s styles', () => {
    const s = studio();
    const spec = { primitive: 'stack' as const, rows: { field: 'field.faqs', list: FAQ as unknown as ListFieldSchema } };
    const ops = insertOps({ owner: SERVICES, parentId: null }, spec, 'element', 'n_top');
    const after = run(s, ...ops);
    const nodes = after.collections.services.settings.template.nodes as Record<string, GraphNode & { children?: string[] }>;
    expect(nodes.n_top.styles?.base).toMatchObject({ paddingInline: { token: 'container.gutter' } });
    const column = nodes[nodes.n_top.children![0]];
    expect(column).toMatchObject({ name: 'Reading column' });
    expect(column.styles?.base).toMatchObject({ maxWidth: { token: 'container.reading' }, marginInline: 'auto' });
    // A theme without a style the list asks for: the list leaves that style out rather than naming it.
    const bare = insertOps(
      { owner: SERVICES, parentId: null },
      { ...spec, rows: { ...spec.rows, tokens: ['space.sm'] } },
      'element',
      'n_bare'
    );
    const band = bare.find((op) => op.type === 'node.insert' && op.newNodeId === 'n_bare') as { startStyles?: { base?: object } };
    expect(band.startStyles?.base).toEqual({ layout: 'stack' });
  });

  it('puts a second list beside the first, whatever part of the first is selected', () => {
    const s = studio();
    const spec = { primitive: 'stack' as const, rows: { field: 'field.faqs', list: FAQ as unknown as ListFieldSchema } };
    const after = run(s, ...insertOps({ owner: SERVICES, parentId: null }, spec, 'element', 'n_first'));
    const tree = after.collections.services.settings.template;
    const nodes = tree.nodes as Record<string, GraphNode & { children?: string[] }>;
    const index = tree.rootIds.indexOf('n_first');
    const column = nodes.n_first.children![0];
    const [heading, list] = nodes[column].children!;
    const row = nodes[nodes[list].children![0]].children![0];
    for (const parentId of ['n_first', column, list, row])
      expect(specPlace(after, { owner: SERVICES, parentId }, spec)).toMatchObject({ parentId: null, index: index + 1 });
    expect(specPlace(after, { owner: SERVICES, parentId: column, index: 1 }, spec)).toMatchObject({ parentId: null, index: index + 1 });
    // Anything else still goes where it was asked.
    expect(specPlace(after, { owner: SERVICES, parentId: row }, { primitive: 'paragraph' })).toMatchObject({ parentId: row });
    expect(heading).toBeTruthy();
  });

  it('keeps the editor’s node IDs in the preview so a row’s element can be selected', () => {
    const { state, heading } = withRepeat();
    const files = generateProject(state, { instrument: true } as never);
    const source = [...files.entries()].find(([p]) => p.includes('services/painting') && p.endsWith('.svelte'))?.[1] ?? '';
    expect(source).toContain(heading);
  });
});

describe('a record’s default layout and a list field', () => {
  it('shows the rows under the field’s name, only for entries that have any', async () => {
    const s = studio();
    const tree = s.collections.services.settings.template;
    const repeat = Object.values(tree.nodes).find((n) => n.kind === 'repeat') as RepeatNode | undefined;
    expect(repeat?.list).toEqual({ $entry: 'field.faqs' });
    const block = Object.values(tree.nodes).find((n) =>
      (n as { children?: string[] }).children?.some(
        (c) => tree.nodes[c]?.kind === 'element' && (tree.nodes[c] as { children?: string[] }).children?.includes(repeat!.id)
      )
    );
    expect(block).toMatchObject({ name: 'Questions', when: { $entry: 'field.faqs' } });
    // Each row: its title cell as its heading, then its other cells, each read from the row and shown while it holds.
    const row = tree.nodes[repeat!.children[0]] as { tag: string; children: string[] };
    expect(row.tag).toBe('li');
    const cells = row.children.map((id) => tree.nodes[id] as unknown as Record<string, unknown>);
    expect(cells[0]).toMatchObject({ kind: 'text', tag: 'h3', text: { $item: 'question' }, when: { $item: 'question' } });
    expect(
      cells.map((c) => (c.text ?? c.image ?? c.link ?? (c.props as { audio?: unknown } | undefined)?.audio ?? c.when) as unknown)
    ).toEqual([
      { $item: 'question' },
      { $item: 'answer' },
      { $item: 'level' },
      'Free',
      { $item: 'photo' },
      { $item: 'guide' },
      { $item: 'clip' }
    ]);
    expect(errors(s)).toEqual([]);
    expect(isDefaultLayout(s, s.collections.services.settings)).toBe(true);
    const files = generateProject(publishedState(s));
    const paint = await page(files, 'painting');
    expect(paint).toContain('Questions');
    expect(paint).toContain('What does painting cost?');
    expect(paint).toContain('It depends on the size.');
    expect(paint).toContain('Basic level');
    expect(paint).toMatch(/guide-1a2b3c4d\.pdf/);
    const plaster = await page(files, 'plastering');
    expect(plaster).not.toContain('What does painting cost?');
    expect(plaster).not.toMatch(/<h2[^>]*>Questions<\/h2>/);
  });

  it('shows a list of single values as plain rows, not a run of headings', () => {
    const s = run(createStarterState('business', 'Harbour Studio', false), {
      type: 'collection.create',
      collectionId: 'services',
      kind: 'structured',
      route: '/services/',
      fields: { times: { type: 'list', label: 'Times', titleField: 'value', fields: { value: { type: 'string', label: 'Value' } } } }
    } as unknown as EditOperation);
    const tree = s.collections.services.settings.template;
    const repeat = Object.values(tree.nodes).find((n) => n.kind === 'repeat') as RepeatNode;
    const row = tree.nodes[repeat.children[0]] as { children: string[] };
    expect(row.children.map((id) => tree.nodes[id])).toEqual([
      expect.objectContaining({ kind: 'text', tag: 'p', text: { $item: 'value' } })
    ]);
  });

  it('gains a list field’s block when one is added to a collection whose layout is still its default', () => {
    let s = run(createStarterState('business', 'Harbour Studio', false), {
      type: 'collection.create',
      collectionId: 'services',
      kind: 'structured',
      route: '/services/',
      fields: { note: { type: 'string', label: 'Note' } }
    } as unknown as EditOperation);
    expect(Object.values(s.collections.services.settings.template.nodes).some((n) => n.kind === 'repeat')).toBe(false);
    s = run(s, {
      type: 'collection.update',
      collectionId: 'services',
      fields: {
        note: { type: 'string', label: 'Note' },
        steps: { type: 'list', label: 'Steps', fields: { step: { type: 'string', label: 'Step' } } }
      }
    } as unknown as EditOperation);
    const repeat = Object.values(s.collections.services.settings.template.nodes).find((n) => n.kind === 'repeat') as RepeatNode | undefined;
    expect(repeat?.list).toEqual({ $entry: 'field.steps' });
    expect(errors(s)).toEqual([]);
  });
});
