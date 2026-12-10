/**
 * A section copied in Webflow's Designer, pasted through Insert (#5385): the clipboard payload is checked whole (its
 * references, nesting and loops), its containers, headings and paragraphs become editable Builder elements in one
 * change that one Undo takes back, what can't come across is counted for the author, and the exported site carries
 * nothing of Webflow's.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElementNode, GraphNode, InstanceNode, OwnerRef, ProjectState, TextNode } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { blocksSaving, introducedDiagnostics, validateState } from '@pipeline/validate';
import { generateProject } from '@generator/index';
import { insertAt, type InsertAt } from '@shared/insert-at';
import { looksLikeWebflow, readWebflow, skippedText, webflowOps, WEBFLOW_LIMITS, WEBFLOW_TYPE, type WebflowBlock } from '@shared/webflow-paste';
import { ProjectSession } from '../../src/main/project/session';

const FIXTURE = readFileSync(join(__dirname, 'fixtures/webflow/designer-section.json'), 'utf8');

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A payload of `nodes`, as Designer wraps them. */
const payload = (nodes: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ type: WEBFLOW_TYPE, payload: { nodes, styles: [], assets: [], ix1: [], ix2: { interactions: [] }, ...extra }, meta: {} });
const text = (id: string, v: string) => ({ _id: id, text: true, v });
const el = (id: string, type: string, children: string[] = [], data: Record<string, unknown> = {}) => ({
  _id: id,
  type,
  tag: 'div',
  classes: [],
  children,
  data
});

/** Where Insert puts an element on the starter's home page with nothing selected, and that page. */
function homePage(): { state: ProjectState; owner: OwnerRef; at: InsertAt } {
  const state = createStarterState('blank', 'Paste', false);
  const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
  return { state, owner, at: { owner, parentId: null } };
}

/** `id`'s subtree in `nodes` as a readable outline: kind, tag and text, with children indented. */
function outline(nodes: Record<string, GraphNode>, id: string): unknown {
  const n = nodes[id];
  if (n.kind === 'text') return `${n.tag}: ${n.text as string}`;
  if (n.kind === 'element') return { [`${n.tag}${n.name ? ` (${n.name})` : ''}`]: n.children.map((c) => outline(nodes, c)) };
  return n.kind;
}

describe('reading a Webflow Designer payload', () => {
  it('recognises the payload by its first characters only', () => {
    expect(looksLikeWebflow(FIXTURE)).toBe(true);
    expect(looksLikeWebflow(`  {"type": "${WEBFLOW_TYPE}", "payload": {}}`)).toBe(true);
    expect(looksLikeWebflow('{"type":"@builder/copy"}')).toBe(false);
    expect(looksLikeWebflow('Gardens that grow with you')).toBe(false);
  });

  it('makes the containers, headings and paragraphs of a Designer copy, and counts what it leaves out', () => {
    const r = readWebflow(FIXTURE);
    if (!r.ok) throw new Error(r.error);
    expect(r.blocks).toHaveLength(1);
    const section = r.blocks[0] as Extract<WebflowBlock, { kind: 'container' }>;
    expect(section).toMatchObject({ kind: 'container', primitive: 'stack', name: 'Hero Section' });
    const container = section.children[0] as Extract<WebflowBlock, { kind: 'container' }>;
    expect(container.children).toEqual([
      { kind: 'heading', level: 1, text: 'Gardens that grow with you', name: 'Hero Heading' },
      { kind: 'paragraph', text: 'We design, plant and care for city gardens all year round.' },
      {
        kind: 'container',
        primitive: 'stack',
        name: 'Services Grid',
        children: [
          {
            kind: 'container',
            primitive: 'stack',
            name: 'Service Card',
            children: [
              { kind: 'heading', level: 3, text: 'Design' },
              { kind: 'container', primitive: 'stack', children: [{ kind: 'paragraph', text: 'Plans drawn around how you use the space.' }] }
            ]
          }
        ]
      },
      {
        kind: 'container',
        primitive: 'stack',
        tag: 'ul',
        children: [
          { kind: 'container', primitive: 'stack', tag: 'li', children: [{ kind: 'paragraph', text: 'Free first visit' }] },
          { kind: 'container', primitive: 'stack', tag: 'li', children: [{ kind: 'paragraph', text: 'Seasonal care plans' }] }
        ]
      }
    ]);
    expect(r.skipped).toEqual({ embed: 2, symbol: 1, image: 1, link: 1, interaction: 1 });
    expect(skippedText(r.skipped)).toBe('Left out 2 embeds, 1 symbol, 1 interaction, 1 image and 1 link block or button.');
  });

  it('reads parsed JSON as well as text, and takes top-level nodes in their order', () => {
    const json = JSON.parse(payload([el('b', 'Heading', ['bt'], { tag: 'h4' }), text('bt', 'Second'), el('a', 'Paragraph', ['at']), text('at', 'Third')]));
    const r = readWebflow(json);
    expect(r.ok && r.blocks).toEqual([
      { kind: 'heading', level: 4, text: 'Second' },
      { kind: 'paragraph', text: 'Third' }
    ]);
  });

  it('turns loose text and inline elements in a container into a paragraph between its blocks', () => {
    const r = readWebflow(
      payload([
        el('d', 'Block', ['t1', 's', 'h', 't2']),
        text('t1', 'Call '),
        el('s', 'Link', ['st'], { link: { url: 'tel:1' } }),
        text('st', '555 0100'),
        el('h', 'Heading', ['ht'], { tag: 'h2' }),
        text('ht', 'Hours'),
        text('t2', '   ')
      ])
    );
    expect(r.ok && r.blocks).toEqual([
      {
        kind: 'container',
        primitive: 'stack',
        children: [
          { kind: 'paragraph', text: 'Call 555 0100' },
          { kind: 'heading', level: 2, text: 'Hours' }
        ]
      }
    ]);
  });

  it('keeps rich text’s headings, paragraphs and lists, which Designer names by tag', () => {
    const tagged = (id: string, tag: string, children: string[]) => ({ _id: id, tag, classes: [], children, data: { tag } });
    const r = readWebflow(
      payload([
        el('r', 'RichText', ['h', 'p', 'l', 'f']),
        tagged('h', 'h2', ['ht']),
        text('ht', 'About'),
        tagged('p', 'p', ['pt']),
        text('pt', 'Family run.'),
        tagged('l', 'ol', ['li']),
        tagged('li', 'li', ['lt']),
        text('lt', 'One'),
        tagged('f', 'figure', [])
      ])
    );
    expect(r.ok && r.blocks).toEqual([
      {
        kind: 'container',
        primitive: 'stack',
        children: [
          { kind: 'heading', level: 2, text: 'About' },
          { kind: 'paragraph', text: 'Family run.' },
          { kind: 'container', primitive: 'stack', tag: 'ol', children: [{ kind: 'container', primitive: 'stack', tag: 'li', children: [{ kind: 'paragraph', text: 'One' }] }] }
        ]
      }
    ]);
    expect(r.ok && r.skipped).toEqual({ image: 1 });
  });

  it('lays out a Row’s or Columns’ children in a line', () => {
    const r = readWebflow(payload([el('row', 'Columns', ['c']), el('c', 'Column', ['p']), el('p', 'Paragraph', ['t']), text('t', 'Left')]));
    expect(r.ok && r.blocks[0]).toMatchObject({ kind: 'container', primitive: 'row', children: [{ kind: 'container', primitive: 'stack' }] });
  });

  describe('refuses a payload whose graph doesn’t hold together, making nothing', () => {
    const broken = 'The copied Webflow content is damaged: its elements don’t fit together. Copy it again in Webflow.';
    it.each([
      ['a child that is not one of its nodes', [el('a', 'Block', ['missing'])]],
      ['a child held by two parents', [el('a', 'Block', ['c']), el('b', 'Block', ['c']), text('c', 'Shared')]],
      ['a node that holds itself', [el('a', 'Block', ['a'])]],
      ['a loop beside a proper tree', [el('top', 'Block', []), el('a', 'Block', ['b']), el('b', 'Block', ['a'])]],
      ['a loop with no top-level node at all', [el('a', 'Block', ['b']), el('b', 'Block', ['a'])]],
      ['two nodes with one ID', [el('a', 'Block', []), el('a', 'Paragraph', [])]],
      ['a node without an ID', [{ type: 'Block', children: [] }]],
      ['children that are not IDs', [{ _id: 'a', type: 'Block', children: [{ _id: 'b' }] }]],
      ['text that holds children', [{ _id: 'a', text: true, v: 'x', children: ['b'] }, text('b', 'y')]]
    ])('%s', (_what, nodes) => {
      expect(readWebflow(payload(nodes))).toEqual({ ok: false, error: broken });
    });

    it('treats "__proto__" and "constructor" as ordinary IDs', () => {
      const r = readWebflow(
        payload([el('__proto__', 'Block', ['constructor']), el('constructor', 'Paragraph', ['toString']), text('toString', 'Still text')])
      );
      expect(r.ok && r.blocks).toEqual([{ kind: 'container', primitive: 'stack', children: [{ kind: 'paragraph', text: 'Still text' }] }]);
      expect(readWebflow(payload([el('a', 'Block', ['__proto__'])]))).toEqual({ ok: false, error: broken });
    });
  });

  it('refuses nesting deeper than the limit, without recursing into it', () => {
    const deep = (levels: number) => {
      const nodes = Array.from({ length: levels }, (_, i) => el(`n${i}`, 'Block', i + 1 < levels ? [`n${i + 1}`] : ['t']));
      return payload([...nodes, text('t', 'Bottom')]);
    };
    expect(readWebflow(deep(WEBFLOW_LIMITS.depth - 1)).ok).toBe(true);
    expect(readWebflow(deep(WEBFLOW_LIMITS.depth + 1))).toEqual({
      ok: false,
      error: `The copied Webflow content nests more than ${WEBFLOW_LIMITS.depth} levels deep. Copy a smaller part of the page.`
    });
    // Far past it, a chain no recursive reading would survive.
    const r = readWebflow(deep(WEBFLOW_LIMITS.nodes - 1));
    expect(r.ok).toBe(false);
  });

  it('refuses a payload too large to read, with too many nodes, or making too many elements', () => {
    expect(readWebflow(' '.repeat(WEBFLOW_LIMITS.chars + 1))).toMatchObject({ ok: false, error: expect.stringMatching(/too large/) });
    const many = Array.from({ length: WEBFLOW_LIMITS.nodes + 1 }, (_, i) => text(`t${i}`, 'x'));
    expect(readWebflow(payload(many))).toMatchObject({ ok: false, error: expect.stringMatching(/more than 4000 elements/) });
    const paras = Array.from({ length: WEBFLOW_LIMITS.made + 1 }, (_, i) => text(`t${i}`, 'x'));
    expect(readWebflow(payload(paras))).toMatchObject({ ok: false, error: expect.stringMatching(/more than 400 elements/) });
  });

  it('refuses what isn’t a Designer payload, and one with nothing that comes across', () => {
    expect(readWebflow('not json')).toEqual({ ok: false, error: 'That isn’t content copied from Webflow’s Designer.' });
    expect(readWebflow('{"type":"other","payload":{"nodes":[]}}')).toEqual({ ok: false, error: 'That isn’t content copied from Webflow’s Designer.' });
    expect(readWebflow(payload([]))).toEqual({ ok: false, error: 'The copied Webflow content holds no elements.' });
    expect(readWebflow(payload([el('e', 'HtmlEmbed'), el('i', 'Image')]))).toEqual({
      ok: false,
      error: 'Nothing in the copied Webflow content can be added: only containers, headings and paragraphs come across. Left out 1 embed and 1 image.'
    });
  });
});

describe('inserting a pasted Webflow section', () => {
  it('adds it as one valid change: a new section on the page, holding the converted elements', () => {
    const { state, owner, at } = homePage();
    const r = readWebflow(FIXTURE);
    if (!r.ok) throw new Error(r.error);
    const before = state.pages[owner.id].tree.rootIds.length;
    const ops = webflowOps(at, r.blocks, 'n_webflowroot');
    const out = applyOperations(state, ops);
    expect(blocksSaving(introducedDiagnostics(validateState(state), validateState(out.state)))).toEqual([]);
    const tree = out.state.pages[owner.id].tree;
    expect(tree.rootIds).toHaveLength(before + 1);
    const section = tree.nodes[tree.rootIds[before]] as InstanceNode;
    expect(section.kind).toBe('instance');
    expect(section.definitionId).toBe('layout.section');
    expect(section.slots?.content).toEqual(['n_webflowroot']);
    expect(outline(tree.nodes, 'n_webflowroot')).toEqual({
      'div (Hero Section)': [
        {
          'div (Container)': [
            'h1: Gardens that grow with you',
            'p: We design, plant and care for city gardens all year round.',
            { 'div (Services Grid)': [{ 'div (Service Card)': ['h3: Design', { div: ['p: Plans drawn around how you use the space.'] }] }] },
            { ul: [{ li: ['p: Free first visit'] }, { li: ['p: Seasonal care plans'] }] }
          ]
        }
      ]
    });
    // Headings start at their level's text style, so an h1 reads as one.
    const h1 = Object.values(tree.nodes).find((n): n is TextNode => n.kind === 'text' && n.tag === 'h1')!;
    expect(h1.styles?.base?.textStyle).toEqual({ token: 'text.h1' });
    const h3 = Object.values(tree.nodes).find((n): n is TextNode => n.kind === 'text' && n.tag === 'h3')!;
    expect(h3.styles?.base?.textStyle).toEqual({ token: 'text.h3' });
  });

  it('goes inside a selected container, as an element inserted there does', () => {
    const { state, owner } = homePage();
    const made = applyOperations(state, webflowOps({ owner, parentId: null }, [{ kind: 'container', primitive: 'stack', children: [] }], 'n_holder'));
    const at = insertAt(made.state, owner, 'element', { owner, instancePath: [], nodeId: 'n_holder' });
    expect(at).toMatchObject({ parentId: 'n_holder' });
    const r = readWebflow(payload([el('h', 'Heading', ['t'], { tag: 'h2' }), text('t', 'Inside'), el('p', 'Paragraph', ['pt']), text('pt', 'And this')]));
    if (!r.ok) throw new Error(r.error);
    const out = applyOperations(made.state, webflowOps(at!, r.blocks, 'n_pasted'));
    const tree = out.state.pages[owner.id].tree;
    // Two blocks: a Stack holds them, so the paste is one thing to select, move or remove.
    expect((tree.nodes.n_holder as ElementNode).children).toEqual(['n_pasted']);
    expect(outline(tree.nodes, 'n_pasted')).toEqual({ div: ['h2: Inside', 'p: And this'] });
  });

  it('is one History entry, which one Undo takes back whole', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-webflow-'));
    dirs.push(dir);
    const s = await ProjectSession.create(dir, createStarterState('blank', 'Paste', false));
    const owner: OwnerRef = { kind: 'page', id: s.state.site.homePageId };
    const before = structuredClone(s.state.pages[owner.id]);
    const r = readWebflow(FIXTURE);
    if (!r.ok) throw new Error(r.error);
    const done = await s.apply({ operations: webflowOps({ owner, parentId: null }, r.blocks) }, { label: 'Paste from Webflow' });
    expect(done.ok).toBe(true);
    expect(Object.keys(s.state.pages[owner.id].tree.nodes).length).toBeGreaterThan(Object.keys(before.tree.nodes).length + 10);
    expect(s.historyInfo()).toMatchObject({ canUndo: true, undoLabel: 'Paste from Webflow' });
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.pages[owner.id]).toEqual(before);
    expect((await s.redo()).ok).toBe(true);
    expect(s.state.pages[owner.id].tree.rootIds).toHaveLength(before.tree.rootIds.length + 1);
    await s.close();
  });

  it('exports plain Svelte with the text and nothing of Webflow’s', () => {
    const { state, at } = homePage();
    const r = readWebflow(FIXTURE);
    if (!r.ok) throw new Error(r.error);
    const out = applyOperations(state, webflowOps(at, r.blocks));
    const files = generateProject(out.state);
    const all = [...files.values()].map((f) => (typeof f === 'string' ? f : Buffer.from(f).toString('utf8'))).join('\n');
    for (const words of ['Gardens that grow with you', 'city gardens all year round.', 'Seasonal care plans']) expect(all).toContain(words);
    for (const left of ['webflow', 'website-files.com', '<script>alert', 'example.com/map', 'example.com/book', 'Book a visit'])
      expect(all.toLowerCase()).not.toContain(left.toLowerCase());
    expect(all).toMatch(/<h1[^>]*>/);
  });
});
