/**
 * Repeating a list field in a collection's layout (#2937): a repeat over `{ $entry: 'field.<name>' }` shows the rows
 * of the entry a layout is shown for, its elements reading each row's cells as `{ $item: cell }`. Only a collection's
 * layout has one, only over a list field, and only reading cells the field has; each entry's page writes its own rows,
 * and none at all for an entry with none. A record's default layout shows a list field without being wired by hand.
 */
import { afterAll, describe, expect, it } from 'vitest';
import type { AssetRecord, GraphNode, OwnerRef, ProjectState, RepeatNode } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { isDefaultLayout } from '@engine/collection-layouts';
import { loopProblem } from '@engine/collection-sources';
import { generateProject } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { materializeTemplate } from '@generator/entry-template';
import { insertOps } from '@shared/insert-at';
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

  it('is inserted from the Insert panel as a list of the entry’s rows, each showing its title cell', () => {
    const s = studio();
    const root = s.collections.services.settings.template.rootIds[0];
    const ops = insertOps(
      { owner: SERVICES, parentId: root },
      { primitive: 'stack', rows: { field: 'field.faqs', title: 'question' } },
      'element'
    );
    const after = run(s, ...ops);
    const nodes = after.collections.services.settings.template.nodes;
    const repeat = Object.values(nodes).find(
      (n) => n.kind === 'repeat' && !Object.hasOwn(s.collections.services.settings.template.nodes, n.id)
    ) as RepeatNode;
    expect(repeat.list).toEqual({ $entry: 'field.faqs' });
    expect(nodes[repeat.children[0]]).toMatchObject({ text: { $item: 'question' }, when: { $item: 'question' } });
    expect(errors(after)).toEqual([]);
    // It goes where it was asked, in a Stack that hides on an entry with no rows.
    const stack = Object.values(nodes).find((n) => (n as { children?: string[] }).children?.includes(repeat.id))!;
    expect((nodes[root] as { children: string[] }).children).toContain(stack.id);
    expect(stack).toMatchObject({ collapseEmpty: true });
    const c = after.collections.services;
    expect((materializeTemplate(after, c, c.entries.en_plaster, {}).nodes[root] as { children: string[] }).children).not.toContain(
      stack.id
    );
    expect((materializeTemplate(after, c, c.entries.en_paint, {}).nodes[root] as { children: string[] }).children).toContain(stack.id);
    // A list of pictures alone starts with its picture.
    const pics = run(s, {
      type: 'collection.update',
      collectionId: 'services',
      fields: {
        faqs: FAQ,
        note: { type: 'string', label: 'Note' },
        shots: { type: 'list', label: 'Shots', fields: { shot: { type: 'image', label: 'Shot' } } }
      }
    } as unknown as EditOperation);
    const withPics = run(
      pics,
      ...insertOps(
        { owner: SERVICES, parentId: pics.collections.services.settings.template.rootIds[0] },
        { primitive: 'stack', rows: { field: 'field.shots', image: 'shot' } },
        'element'
      )
    );
    const picNodes = withPics.collections.services.settings.template.nodes;
    const picRepeat = Object.values(picNodes).find(
      (n) => n.kind === 'repeat' && !Object.hasOwn(pics.collections.services.settings.template.nodes, n.id)
    ) as RepeatNode;
    expect(picRepeat.list).toEqual({ $entry: 'field.shots' });
    expect(picNodes[picRepeat.children[0]]).toMatchObject({ kind: 'image', image: { $item: 'shot' }, when: { $item: 'shot' } });
    expect(errors(withPics)).toEqual([]);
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
