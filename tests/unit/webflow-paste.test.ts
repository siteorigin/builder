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
import type { AssetRecord, ElementNode, GraphNode, ImageNode, InstanceNode, OwnerRef, ProjectState, TextNode } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { FOUNDATION_AUTHOR } from './fixtures/packs';
import { makeInstance } from '@engine/install';
import { applyOperations } from '@pipeline/apply';
import { blocksSaving, introducedDiagnostics, validateState } from '@pipeline/validate';
import { generateProject } from '@generator/index';
import { insertAt, type InsertAt } from '@shared/insert-at';
import {
  looksLikeWebflow,
  placeWebflowImages,
  readWebflow,
  skippedText,
  webflowImages,
  webflowOps,
  WEBFLOW_LIMITS,
  WEBFLOW_TYPE,
  type WebflowBlock
} from '@engine/webflow-paste';
import { parseStyleLess, stylesFor, webflowLook } from '@engine/webflow-styles';
import { ProjectSession } from '../../src/main/project/session';

const FIXTURE = readFileSync(join(__dirname, 'fixtures/webflow/designer-section.json'), 'utf8');

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A payload of `nodes`, as Designer wraps them. */
const payload = (nodes: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: WEBFLOW_TYPE,
    payload: { nodes, styles: [], assets: [], ix1: [], ix2: { interactions: [] }, ...extra },
    meta: {}
  });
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

  it('makes the containers, headings, paragraphs and images of a Designer copy, with their base styles, and counts what it leaves out', () => {
    const r = readWebflow(FIXTURE);
    if (!r.ok) throw new Error(r.error);
    expect(r.blocks).toHaveLength(1);
    const section = r.blocks[0] as Extract<WebflowBlock, { kind: 'container' }>;
    // The class's base styles only: its tablet variant (64px) stays out.
    expect(section).toMatchObject({
      kind: 'container',
      primitive: 'stack',
      name: 'Hero Section',
      styles: { paddingBlockStart: '96px', paddingBlockEnd: '96px', background: 'hsla(120, 30%, 95%, 1.00)' }
    });
    const container = section.children[0] as Extract<WebflowBlock, { kind: 'container' }>;
    expect(container.styles).toEqual({ maxWidth: '1100px' });
    expect(container.children).toEqual([
      {
        kind: 'heading',
        level: 1,
        text: 'Gardens that grow with you',
        name: 'Hero Heading',
        styles: { fontSize: '56px', lineHeight: '1.1' }
      },
      { kind: 'paragraph', text: 'We design, plant and care for city gardens all year round.' },
      {
        kind: 'container',
        primitive: 'stack',
        name: 'Services Grid',
        styles: { layout: 'grid', gridTemplate: '1fr 1fr', columnGap: '24px' },
        children: [
          {
            kind: 'container',
            primitive: 'stack',
            name: 'Service Card',
            styles: {
              paddingBlockStart: '24px',
              paddingInlineEnd: '24px',
              paddingBlockEnd: '24px',
              paddingInlineStart: '24px',
              radius: '12px'
            },
            children: [
              { kind: 'heading', level: 3, text: 'Design' },
              {
                kind: 'container',
                primitive: 'stack',
                children: [{ kind: 'paragraph', text: 'Plans drawn around how you use the space.' }]
              }
            ]
          },
          { kind: 'image', url: 'https://cdn.prod.website-files.com/64f0/64f0a1b2c3d4e5f6a7b8c9d0_garden.jpg', alt: '' }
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
    expect(r.skipped).toEqual({ embed: 2, symbol: 1, link: 1, interaction: 1 });
    expect(skippedText(r.skipped)).toBe('Left out 2 embeds, 1 symbol, 1 interaction and 1 link block or button.');
    expect(webflowImages(r.blocks)).toEqual(['https://cdn.prod.website-files.com/64f0/64f0a1b2c3d4e5f6a7b8c9d0_garden.jpg']);
  });

  it('reads parsed JSON as well as text, and takes top-level nodes in their order', () => {
    const json = JSON.parse(
      payload([el('b', 'Heading', ['bt'], { tag: 'h4' }), text('bt', 'Second'), el('a', 'Paragraph', ['at']), text('at', 'Third')])
    );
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
          {
            kind: 'container',
            primitive: 'stack',
            tag: 'ol',
            children: [{ kind: 'container', primitive: 'stack', tag: 'li', children: [{ kind: 'paragraph', text: 'One' }] }]
          }
        ]
      }
    ]);
    expect(r.ok && r.skipped).toEqual({ image: 1 });
  });

  it('lays out a Row’s or Columns’ children in a line', () => {
    const r = readWebflow(payload([el('row', 'Columns', ['c']), el('c', 'Column', ['p']), el('p', 'Paragraph', ['t']), text('t', 'Left')]));
    expect(r.ok && r.blocks[0]).toMatchObject({
      kind: 'container',
      primitive: 'row',
      children: [{ kind: 'container', primitive: 'stack' }]
    });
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
      ['text that holds children', [{ _id: 'a', text: true, v: 'x', children: ['b'] }, text('b', 'y')]],
      ['a child named twice by one parent', [el('a', 'Block', ['c', 'c']), text('c', 'Twice')]]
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
    // A chain of `levels` blocks with text at the bottom nests levels + 1 deep: the limit is reached exactly, then passed by one.
    expect(readWebflow(deep(WEBFLOW_LIMITS.depth))).toEqual({
      ok: false,
      error: `The copied Webflow content nests more than ${WEBFLOW_LIMITS.depth} levels deep. Copy a smaller part of the page.`
    });
    // Far past it, a chain no recursive reading would survive.
    const r = readWebflow(deep(WEBFLOW_LIMITS.nodes - 1));
    expect(r.ok).toBe(false);
  });

  it('refuses a payload too large to read, with too many nodes, too much text, or taking too many operations', () => {
    expect(readWebflow(' '.repeat(WEBFLOW_LIMITS.chars + 1))).toMatchObject({ ok: false, error: expect.stringMatching(/too large/) });
    const many = Array.from({ length: WEBFLOW_LIMITS.nodes + 1 }, (_, i) => text(`t${i}`, 'x'));
    expect(readWebflow(payload(many))).toMatchObject({ ok: false, error: expect.stringMatching(/more than 4000 elements/) });
    const tooMuchText = /more text than a paste can take \(16,384 characters in one text, 65,536 in all\)/;
    expect(readWebflow(payload([el('p', 'Paragraph', ['t']), text('t', 'a'.repeat(WEBFLOW_LIMITS.text))])).ok).toBe(true);
    expect(readWebflow(payload([el('p', 'Paragraph', ['t']), text('t', 'a'.repeat(WEBFLOW_LIMITS.text + 1))]))).toMatchObject({
      ok: false,
      error: expect.stringMatching(tooMuchText)
    });
    const longOnes = Array.from({ length: 5 }, (_, i) => [
      el(`p${i}`, 'Paragraph', [`t${i}`]),
      text(`t${i}`, 'a'.repeat(WEBFLOW_LIMITS.text))
    ]).flat();
    expect(readWebflow(payload(longOnes))).toMatchObject({ ok: false, error: expect.stringMatching(tooMuchText) });
    // As many paragraphs as the operations allow, with the Stack and the Section around them, and one more.
    const paras = (n: number) =>
      payload([
        el(
          'd',
          'Block',
          Array.from({ length: n }, (_, i) => `t${i}`)
        ),
        ...Array.from({ length: n }, (_, i) => el(`t${i}`, 'Heading', [`x${i}`], { tag: 'h2' })),
        ...Array.from({ length: n }, (_, i) => text(`x${i}`, 'x'))
      ]);
    expect(readWebflow(paras(WEBFLOW_LIMITS.operations - 3)).ok).toBe(true);
    expect(readWebflow(paras(WEBFLOW_LIMITS.operations - 2))).toMatchObject({
      ok: false,
      error: expect.stringMatching(/too many elements to paste at once/)
    });
  });

  it('leaves out a symbol or embed inside a heading’s text, words and all, and counts it', () => {
    const r = readWebflow(
      payload([
        el('h', 'Heading', ['a', 's', 'b'], { tag: 'h2' }),
        text('a', 'Our '),
        el('s', 'Span', ['sym', 'e', 'w']),
        el('sym', 'SymbolInstance', ['st'], { sym: { id: 'x' } }),
        text('st', 'SECRET SYMBOL TEXT'),
        el('e', 'HtmlEmbed', []),
        text('w', 'best'),
        text('b', ' work')
      ])
    );
    expect(r.ok && r.blocks).toEqual([{ kind: 'heading', level: 2, text: 'Our best work' }]);
    expect(r.ok && r.skipped).toEqual({ symbol: 1, embed: 1 });
  });

  it('adds no empty box for a container whose content was all left out, but keeps one empty in Webflow', () => {
    expect(readWebflow(payload([el('s', 'Section', ['e']), el('e', 'HtmlEmbed')]))).toEqual({
      ok: false,
      error:
        'Nothing in the copied Webflow content can be added: only containers, headings, paragraphs and images come across. Left out 1 embed.'
    });
    const r = readWebflow(payload([el('s', 'Section', ['e', 'empty']), el('e', 'HtmlEmbed'), el('empty', 'Block')]));
    expect(r.ok && r.blocks).toEqual([
      { kind: 'container', primitive: 'stack', children: [{ kind: 'container', primitive: 'stack', children: [] }] }
    ]);
  });

  it('makes a list item a list item only inside a list', () => {
    const r = readWebflow(payload([el('li', 'ListItem', ['t']), text('t', 'On its own')]));
    expect(r.ok && r.blocks).toEqual([{ kind: 'container', primitive: 'stack', children: [{ kind: 'paragraph', text: 'On its own' }] }]);
    const list = readWebflow(
      payload([
        el('l', 'List', ['h', 'li'], { tag: 'ol' }),
        el('h', 'Heading', ['ht']),
        text('ht', 'Loose'),
        el('li', 'ListItem', ['t']),
        text('t', 'Item')
      ])
    );
    expect(list.ok && list.blocks).toEqual([
      {
        kind: 'container',
        primitive: 'stack',
        tag: 'ol',
        children: [
          { kind: 'container', primitive: 'stack', tag: 'li', children: [{ kind: 'heading', level: 2, text: 'Loose' }] },
          { kind: 'container', primitive: 'stack', tag: 'li', children: [{ kind: 'paragraph', text: 'Item' }] }
        ]
      }
    ]);
  });

  it('leaves out a symbol-marked list item or line break, and joins loose text across a line break', () => {
    const r = readWebflow(
      payload([
        el('l', 'List', ['a', 'b']),
        { ...el('a', 'ListItem', ['at']), data: { symbolId: 'x' } },
        text('at', 'Symbol words'),
        el('b', 'ListItem', ['bt']),
        text('bt', 'Kept'),
        el('d', 'Block', ['t1', 'br', 't2']),
        text('t1', 'One'),
        { _id: 'br', tag: 'br', classes: [], children: [], data: { tag: 'br' } },
        text('t2', 'line')
      ])
    );
    expect(r.ok && r.blocks).toEqual([
      {
        kind: 'container',
        primitive: 'stack',
        tag: 'ul',
        children: [{ kind: 'container', primitive: 'stack', tag: 'li', children: [{ kind: 'paragraph', text: 'Kept' }] }]
      },
      { kind: 'container', primitive: 'stack', children: [{ kind: 'paragraph', text: 'One line' }] }
    ]);
    expect(r.ok && r.skipped).toEqual({ symbol: 1 });
  });

  it('keeps a list or list item that was empty in Webflow, and drops one whose content was all left out', () => {
    expect(
      readWebflow(payload([el('l', 'List', [])])).ok && (readWebflow(payload([el('l', 'List', [])])) as { blocks: unknown }).blocks
    ).toEqual([{ kind: 'container', primitive: 'stack', tag: 'ul', children: [] }]);
    const r = readWebflow(payload([el('l', 'List', ['a', 'b']), el('a', 'ListItem', []), el('b', 'ListItem', ['i']), el('i', 'Image')]));
    expect(r.ok && r.blocks).toEqual([
      { kind: 'container', primitive: 'stack', tag: 'ul', children: [{ kind: 'container', primitive: 'stack', tag: 'li', children: [] }] }
    ]);
    expect(r.ok && r.skipped).toEqual({ image: 1 });
  });

  it('counts interactions once each, newer copies’ by the events that start them, and ignores empty entries', () => {
    const one = [el('p', 'Paragraph', ['t']), text('t', 'Hi')];
    const ix = (extra: Record<string, unknown>) => {
      const r = readWebflow(payload(one, extra));
      return r.ok ? r.skipped.interaction : undefined;
    };
    expect(ix({ ix2: { interactions: [], events: [{ id: 'e-1' }, { id: 'e-2' }], actionLists: [{ id: 'a' }] } })).toBe(2);
    expect(ix({ ix2: { interactions: [{ id: 'i' }], events: [{ id: 'e-1' }] } })).toBe(1);
    expect(ix({ ix1: [null, { id: 'old' }], ix2: { interactions: [] } })).toBe(1);
    expect(ix({ ix1: [null], ix2: {} })).toBeUndefined();
  });

  it('refuses what isn’t a Designer payload, and one with nothing that comes across', () => {
    expect(readWebflow('not json')).toEqual({ ok: false, error: 'That isn’t content copied from Webflow’s Designer.' });
    expect(readWebflow('{"type":"other","payload":{"nodes":[]}}')).toEqual({
      ok: false,
      error: 'That isn’t content copied from Webflow’s Designer.'
    });
    expect(readWebflow(payload([]))).toEqual({ ok: false, error: 'The copied Webflow content holds no elements.' });
    expect(readWebflow(payload([el('e', 'HtmlEmbed'), el('i', 'Image')]))).toEqual({
      ok: false,
      error:
        'Nothing in the copied Webflow content can be added: only containers, headings, paragraphs and images come across. Left out 1 embed and 1 image.'
    });
  });
});

describe('inserting a pasted Webflow section', () => {
  it('adds it as one valid change: a new section on the page, holding the converted elements', () => {
    const { state, owner, at } = homePage();
    const r = readWebflow(FIXTURE);
    if (!r.ok) throw new Error(r.error);
    const before = state.pages[owner.id].rootIds.length;
    const ops = webflowOps(state, at, r.blocks, 'n_webflowroot');
    const out = applyOperations(state, ops);
    expect(introducedDiagnostics(validateState(state), validateState(out.state)).filter(blocksSaving)).toEqual([]);
    const tree = out.state.pages[owner.id];
    expect(tree.rootIds).toHaveLength(before + 1);
    const section = tree.nodes[tree.rootIds[before]] as InstanceNode;
    expect(section.kind).toBe('instance');
    expect(section.definitionId).toMatch(/(^|\.)layout\.section$/);
    expect(section.slots?.content).toEqual(['n_webflowroot']);
    expect(outline(tree.nodes, 'n_webflowroot')).toEqual({
      'div (Hero Section)': [
        {
          'div (Container)': [
            'h1: Gardens that grow with you',
            'p: We design, plant and care for city gardens all year round.',
            {
              'div (Services Grid)': [{ 'div (Service Card)': ['h3: Design', { div: ['p: Plans drawn around how you use the space.'] }] }]
            },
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
    const made = applyOperations(
      state,
      webflowOps(state, { owner, parentId: null }, [{ kind: 'container', primitive: 'stack', children: [] }], 'n_holder')
    );
    const at = insertAt(made.state, owner, 'element', { owner, instancePath: [], nodeId: 'n_holder' });
    expect(at).toMatchObject({ parentId: 'n_holder' });
    const r = readWebflow(
      payload([el('h', 'Heading', ['t'], { tag: 'h2' }), text('t', 'Inside'), el('p', 'Paragraph', ['pt']), text('pt', 'And this')])
    );
    if (!r.ok) throw new Error(r.error);
    const out = applyOperations(made.state, webflowOps(made.state, at!, r.blocks, 'n_pasted'));
    const tree = out.state.pages[owner.id];
    // Two blocks: a Stack holds them, so the paste is one thing to select, move or remove.
    expect((tree.nodes.n_holder as ElementNode).children).toEqual(['n_pasted']);
    expect(outline(tree.nodes, 'n_pasted')).toEqual({ div: ['h2: Inside', 'p: And this'] });
  });

  it('pastes a lone heading inside a Stack, so it is placed and checked as one, starting in its level’s text style', () => {
    const { state, at } = homePage();
    const r = readWebflow(payload([el('h', 'Heading', ['t'], { tag: 'h5' }), text('t', 'Small print')]));
    if (!r.ok) throw new Error(r.error);
    const ops = webflowOps(state, at, r.blocks, 'n_lone');
    expect(ops.find((op) => op.type === 'node.insert' && op.newNodeId === 'n_lone')).toMatchObject({ primitive: 'stack' });
    const out = applyOperations(state, ops);
    const tree = out.state.pages[at.owner.id];
    expect(outline(tree.nodes, 'n_lone')).toEqual({ div: ['h5: Small print'] });
    const h5 = Object.values(tree.nodes).find((n): n is TextNode => n.kind === 'text' && n.tag === 'h5')!;
    expect(h5.styles?.base?.textStyle).toEqual({ token: 'text.h4' });
  });

  it('becomes a list item when it goes into a selected list, or an item holding it when it is a list itself', () => {
    const { state, owner } = homePage();
    const made = applyOperations(state, [
      ...webflowOps(state, { owner, parentId: null }, [{ kind: 'container', primitive: 'stack', tag: 'ul', children: [] }], 'n_list')
    ]);
    const at = insertAt(made.state, owner, 'element', { owner, instancePath: [], nodeId: 'n_list' });
    expect(at).toMatchObject({ parentId: 'n_list' });
    for (const [nodes, want] of [
      [[el('h', 'Heading', ['t'], { tag: 'h3' }), text('t', 'An item')], { li: ['h3: An item'] }],
      [[el('l', 'List', ['i']), el('i', 'ListItem', ['t']), text('t', 'Nested')], { li: [{ ul: [{ li: ['p: Nested'] }] }] }]
    ] as const) {
      const r = readWebflow(payload([...nodes]));
      if (!r.ok) throw new Error(r.error);
      const out = applyOperations(made.state, webflowOps(made.state, at!, r.blocks, 'n_item'));
      expect(introducedDiagnostics(validateState(made.state), validateState(out.state)).filter(blocksSaving)).toEqual([]);
      expect(outline(out.state.pages[owner.id].nodes, 'n_item')).toEqual(want);
    }
  });

  it('becomes a list item in a component’s slot that renders directly inside a list', () => {
    const { state, owner } = homePage();
    const def = {
      ...FOUNDATION_AUTHOR.managed({
        componentId: 'test.list-outlet',
        name: 'List outlet',
        category: 'content',
        tags: [],
        icon: 'sparkles',
        description: '',
        properties: {},
        parts: {},
        slots: { items: { label: 'Items' } },
        build: (b) => b.el('root', 'ul', {}, [b.slot('items-slot', 'items')])
      }),
      owner: 'project' as const
    };
    state.components[def.id] = def;
    const inst = makeInstance(def, {});
    state.pages[owner.id].nodes[inst.id] = inst;
    state.pages[owner.id].rootIds.push(inst.id);
    const r = readWebflow(payload([el('l', 'List', ['i']), el('i', 'ListItem', ['t']), text('t', 'Nested')]));
    if (!r.ok) throw new Error(r.error);
    const out = applyOperations(state, webflowOps(state, { owner, parentId: inst.id, slot: 'items' }, r.blocks, 'n_slotted'));
    expect(introducedDiagnostics(validateState(state), validateState(out.state)).filter(blocksSaving)).toEqual([]);
    expect(outline(out.state.pages[owner.id].nodes, 'n_slotted')).toEqual({ li: [{ ul: [{ li: ['p: Nested'] }] }] });
  });

  it('takes no more operations than it counted: exactly the limit for named, retagged headings on a page', () => {
    const { state, at } = homePage();
    const named = (n: number) =>
      payload(
        [
          el(
            'd',
            'Block',
            Array.from({ length: n }, (_, i) => `h${i}`)
          ),
          ...Array.from({ length: n }, (_, i) => ({ ...el(`h${i}`, 'Heading', [`x${i}`], { tag: 'h3' }), classes: ['c'] })),
          ...Array.from({ length: n }, (_, i) => text(`x${i}`, 'x'))
        ],
        { styles: [{ _id: 'c', name: 'Card title' }] }
      );
    // The Block, the Section around it, and three each (insert, tag, name): 2 + 79 × 3 = 239, within 240 with the
    // Stack it never needs; 80 are refused.
    const r = readWebflow(named(79));
    if (!r.ok) throw new Error(r.error);
    const ops = webflowOps(state, at, r.blocks);
    expect(ops.length).toBeLessThanOrEqual(WEBFLOW_LIMITS.operations);
    expect(ops).toHaveLength(2 + 79 * 3);
    expect(readWebflow(named(80))).toMatchObject({ ok: false, error: expect.stringMatching(/too many elements to paste at once/) });
  });

  it('is one History entry, which one Undo takes back whole', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-webflow-'));
    dirs.push(dir);
    const s = await ProjectSession.create(dir, createStarterState('blank', 'Paste', false));
    const owner: OwnerRef = { kind: 'page', id: s.state.site.homePageId };
    const before = structuredClone(s.state.pages[owner.id]);
    const r = readWebflow(FIXTURE);
    if (!r.ok) throw new Error(r.error);
    const done = await s.apply({ operations: webflowOps(s.state, { owner, parentId: null }, r.blocks) }, { label: 'Paste from Webflow' });
    expect(done.ok).toBe(true);
    expect(Object.keys(s.state.pages[owner.id].nodes).length).toBeGreaterThan(Object.keys(before.nodes).length + 10);
    expect(s.historyInfo()).toMatchObject({ canUndo: true, undoLabel: 'Paste from Webflow' });
    const pasted = structuredClone(s.state.pages[owner.id]);
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.pages[owner.id]).toEqual(before);
    expect((await s.redo()).ok).toBe(true);
    expect(s.state.pages[owner.id]).toEqual(pasted);
    expect(s.historyInfo().entries.filter((e) => e.applied)).toHaveLength(1);
    await s.close();
  });

  it('changes nothing, and adds no History entry, when the project has moved on since the paste was planned', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-webflow-'));
    dirs.push(dir);
    const s = await ProjectSession.create(dir, createStarterState('blank', 'Paste', false));
    const owner: OwnerRef = { kind: 'page', id: s.state.site.homePageId };
    const r = readWebflow(FIXTURE);
    if (!r.ok) throw new Error(r.error);
    const planned = s.revision;
    const ops = webflowOps(s.state, { owner, parentId: null }, r.blocks);
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Moved on' }] }, { label: 'Rename site' })).ok).toBe(true);
    const page = structuredClone(s.state.pages[owner.id]);
    const entries = s.historyInfo().entries.length;
    expect((await s.apply({ operations: ops, expectedRevision: planned }, { label: 'Paste from Webflow' })).ok).toBe(false);
    expect(s.state.pages[owner.id]).toEqual(page);
    expect(s.historyInfo().entries).toHaveLength(entries);
    await s.close();
  });

  it('exports plain Svelte with the text and nothing of Webflow’s', () => {
    const { state, at } = homePage();
    const fixture = JSON.parse(FIXTURE);
    // Text that looks like markup stays text.
    fixture.payload.nodes.find((n: { _id: string }) => n._id.endsWith('a024')).v = 'Seasonal care plans <b>not bold</b> {x}';
    const r = readWebflow(fixture);
    if (!r.ok) throw new Error(r.error);
    const out = applyOperations(state, webflowOps(state, at, r.blocks));
    // As the site is exported: no editor instrumentation.
    const files = generateProject(out.state, { instrument: false });
    const all = [...files.values()].map((f) => (typeof f === 'string' ? f : Buffer.from(f).toString('utf8'))).join('\n');
    for (const words of ['Gardens that grow with you', 'city gardens all year round.', 'Seasonal care plans']) expect(all).toContain(words);
    for (const left of ['webflow', 'website-files.com', '<script>alert', 'example.com/map', 'example.com/book', 'Book a visit'])
      expect(all.toLowerCase()).not.toContain(left.toLowerCase());
    expect(all).toMatch(/<h1[^>]*>/);
    expect(all).not.toContain('<b>not bold</b>');
    expect(all).not.toContain('data-so-node');
  });
});

const GARDEN = 'https://cdn.prod.website-files.com/64f0/64f0a1b2c3d4e5f6a7b8c9d0_garden.jpg';
const none = () => undefined;

describe('mapping a Webflow class’s base styles (#5389)', () => {
  it('reads styleLess declaration by declaration, a semicolon in an address, quotes or raw text splitting nothing', () => {
    expect(
      parseStyleLess(
        'padding-top: 96px; Background-Image: url("https://x.test/a;b.jpg"); content: "a;b"; will-change: @raw<|a; b|>;; bad; color:red'
      )
    ).toEqual([
      ['padding-top', '96px'],
      ['background-image', 'url("https://x.test/a;b.jpg")'],
      ['content', '"a;b"'],
      ['will-change', '@raw<|a; b|>'],
      ['color', 'red']
    ]);
  });

  it('maps layout, gap, padding, type and colour to the values the controls take, the later of two winning', () => {
    const look = webflowLook(
      'display: flex; flex-direction: column; justify-content: flex-start; align-items: flex-end; gap: 8px 16px; padding: 10px 20px; padding-left: 4px; font-weight: bold; text-align: left; text-transform: uppercase; letter-spacing: 1px; color: #333; background-color: white; font-size: 18px; font-size: 20px',
      none
    );
    expect(look.styles).toEqual({
      layout: 'stack',
      justify: 'start',
      align: 'end',
      rowGap: '8px',
      columnGap: '16px',
      paddingBlockStart: '10px',
      paddingInlineEnd: '20px',
      paddingBlockEnd: '10px',
      paddingInlineStart: '4px',
      fontWeight: '700',
      textAlign: 'start',
      textTransform: 'uppercase',
      letterSpacing: '1px',
      color: '#333',
      background: 'white',
      fontSize: '20px'
    });
    expect(webflowLook('display: flex; flex-wrap: wrap; grid-row-gap: 12px; grid-column-gap: 12px', none).styles).toEqual({
      layout: 'row',
      wrap: true,
      gap: '12px'
    });
    // Alignment and columns are kept only in the layout that reads them.
    expect(webflowLook('align-items: center; grid-template-columns: 1fr 1fr', none).styles).toEqual({});
    // Space around has no control: the children are spaced out, as space between does.
    expect(webflowLook('display: flex; justify-content: space-around', none).styles).toEqual({ layout: 'row', justify: 'space-between' });
    expect(webflowLook('display: flex; justify-content: space-evenly', none).styles).toEqual({ layout: 'row', justify: 'space-between' });
    // An H Flex is a flexbox by its type: its class's alignment and wrap count without saying so.
    expect(webflowLook('align-items: center; justify-content: center; flex-wrap: wrap', none, 'row').styles).toEqual({
      layout: 'row',
      align: 'center',
      justify: 'center',
      wrap: true
    });
    // A shorthand with a value CSS can't take is ignored whole, as CSS ignores it.
    expect(webflowLook('padding-top: 12px; padding: 4px -8px; gap: 12px; gap: 4px -8px', none).styles).toEqual({
      paddingBlockStart: '12px',
      gap: '12px'
    });
  });

  it('makes per-side borders one border when the sides agree, and each side its own when they don’t; corners alike', () => {
    const sides = (bottom: string) =>
      ['top', 'right', 'bottom', 'left']
        .map((s) => `border-${s}-style: solid; border-${s}-width: 1px; border-${s}-color: ${s === 'bottom' ? bottom : '#ddd'};`)
        .join(' ');
    expect(webflowLook(sides('#ddd'), none).styles).toEqual({ border: '1px solid #ddd' });
    expect(webflowLook(sides('red'), none).styles).toEqual({
      borderBlockStart: '1px solid #ddd',
      borderInlineEnd: '1px solid #ddd',
      borderBlockEnd: '1px solid red',
      borderInlineStart: '1px solid #ddd'
    });
    const colors = ['#111', '#222', 'red', '#444'];
    const apart = ['top', 'right', 'bottom', 'left'].map((s, i) => `border-${s}: 1px solid ${colors[i]};`).join(' ');
    expect(webflowLook(apart, none).styles).toEqual({
      borderBlockStart: '1px solid #111',
      borderInlineEnd: '1px solid #222',
      borderBlockEnd: '1px solid red',
      borderInlineStart: '1px solid #444'
    });
    // A shorthand sets what it leaves out as CSS does, for a longhand after it to finish.
    expect(webflowLook('border: solid red; border-width: 2px', none).styles).toEqual({ border: '2px solid red' });
    expect(webflowLook('border: 2px red', none).styles).toEqual({});
    // A shorthand CSS ignores (two colours) leaves what came before; a keyword for the whole border starts it afresh.
    expect(webflowLook('border: 1px solid #111; border: 1px solid red blue', none).styles).toEqual({ border: '1px solid #111' });
    // A line with no field is left out, never read as a colour.
    expect(webflowLook('border: 1px solid red; border: 2px groove blue', none).styles).toEqual({});
    expect(webflowLook('border: initial; border-width: 2px; border-style: solid', none).styles).toEqual({
      border: '2px solid currentcolor'
    });
    expect(webflowLook('border: 2px dashed #000; border-left: none', none).styles).toEqual({
      borderBlockStart: '2px dashed #000',
      borderInlineEnd: '2px dashed #000',
      borderBlockEnd: '2px dashed #000'
    });
    const corners = ['top-left', 'top-right', 'bottom-right', 'bottom-left'].map((c) => `border-${c}-radius: 8px;`).join(' ');
    expect(webflowLook(corners, none).styles).toEqual({ radius: '8px' });
    expect(webflowLook('border-radius: 8px 0', none).styles).toEqual({
      radiusStartStart: '8px',
      radiusStartEnd: '0',
      radiusEndEnd: '8px',
      radiusEndStart: '0'
    });
    expect(webflowLook('border-radius: 1px 2px 3px 4px', none).styles).toEqual({
      radiusStartStart: '1px',
      radiusStartEnd: '2px',
      radiusEndEnd: '3px',
      radiusEndStart: '4px'
    });
    // An elliptical corner has no control; a division inside calc() is no ellipse.
    expect(webflowLook('border-radius: 8px / 4px', none).styles).toEqual({});
    expect(webflowLook('border-radius: calc(24px / 2)', none).styles).toEqual({ radius: 'calc(24px / 2)' });
  });

  it('leaves out Webflow variables, raw text, important values and properties Builder has no control for', () => {
    expect(
      webflowLook(
        'color: @var_variable-1a2b; background-color: var(--brand); padding-top: @raw<|1px|>; margin-top: 4px; font-family: Inter, sans-serif; position: absolute; font-size: 12px !important',
        none
      ).styles
    ).toEqual({});
  });

  it('keeps a background picture by its address, from Designer’s asset reference or one url(), sized and placed as it was', () => {
    const urls = new Map([['64f0a1b2c3d4e5f6a7b8c9d0', GARDEN]]);
    expect(
      webflowLook(
        'background-image: @img_64f0a1b2c3d4e5f6a7b8c9d0; background-size: cover; background-repeat: repeat-x; background-position: 20% 80%',
        (id) => urls.get(id)
      ).background
    ).toEqual({ url: GARDEN, size: 'cover', repeat: 'repeat-x', position: '20% 80%' });
    expect(webflowLook("background-image: url('https://x.test/a.png'); background-size: cover", none).background).toEqual({
      url: 'https://x.test/a.png',
      size: 'cover',
      position: '0% 0%'
    });
    // Fitted with nothing more said, it starts at the top left corner and tiles, as CSS draws it.
    expect(webflowLook("background-image: url('https://x.test/a.png'); background-size: contain", none).background).toEqual({
      url: 'https://x.test/a.png',
      size: 'contain',
      repeat: 'repeat',
      position: '0% 0%'
    });
    // A picture cleared and set again keeps its size; an address may say "important".
    expect(
      webflowLook(
        "background-size: contain; background-image: none; background-image: url('https://x.test/offer!important.png'); background-position: 50% 50%; background-repeat: no-repeat",
        none
      ).background
    ).toEqual({ url: 'https://x.test/offer!important.png', size: 'contain', repeat: 'no-repeat', position: '50% 50%' });
    // At its own size, as CSS draws a picture the class doesn't size.
    expect(webflowLook("background-image: url('https://x.test/a.png')", none).background).toEqual({
      url: 'https://x.test/a.png',
      size: 'tile'
    });
    // Several layers, a picture with a gradient, one from no site, or an asset the payload doesn't list: none.
    for (const v of [
      '@img_a, @img_b',
      'linear-gradient(red, blue), url(https://x.test/a.png)',
      'url(data:image/png;base64,AAAA)',
      'url(/a.png)',
      '@img_gone'
    ])
      expect(webflowLook(`background-image: ${v}`, none).background).toBeUndefined();
    // A picture of the site's whose address the copy doesn't give is said to be lost; one from nowhere isn't a picture.
    expect(webflowLook('background-image: @img_gone', none).lostPicture).toBe(true);
    expect(webflowLook('background-image: @img_gone; background-image: none', none).lostPicture).toBeUndefined();
    expect(webflowLook('background-image: url(/a.png)', none).lostPicture).toBeUndefined();
  });

  it('gives each kind of element only the styles it takes, each a value its control takes', () => {
    const styles = { fontSize: '20px', paddingBlockStart: '8px', layout: 'grid', radius: '4px', color: 'url(x)', maxWidth: '10px' };
    expect(stylesFor('text', styles)).toEqual({ fontSize: '20px', paddingBlockStart: '8px', radius: '4px', maxWidth: '10px' });
    expect(stylesFor('element', styles)).toEqual({ paddingBlockStart: '8px', layout: 'grid', radius: '4px', maxWidth: '10px' });
    expect(stylesFor('image', styles)).toEqual({ radius: '4px', maxWidth: '10px' });
  });

  it('styles an element by its base class, never the combo class after it', () => {
    const r = readWebflow(
      payload([{ ...el('b', 'Block'), classes: ['combo', 'base'] }], {
        styles: [
          { _id: 'base', name: 'Card', comb: '', styleLess: 'padding-top: 8px;' },
          { _id: 'combo', name: 'is-dark', comb: '&', styleLess: 'background-color: black;' }
        ]
      })
    );
    expect(r.ok && r.blocks).toEqual([
      { kind: 'container', primitive: 'stack', name: 'Card', styles: { paddingBlockStart: '8px' }, children: [] }
    ]);
  });

  it('reads an image’s alt text, a decorative mark, and its picture from its asset when it shows none', () => {
    const r = readWebflow(
      payload(
        [
          el('s', 'Section', ['a', 'b', 'c']),
          el('a', 'Image', [], { attr: { src: 'https://x.test/a.jpg', alt: ' A  path ' } }),
          el('b', 'Image', [], { img: { id: 'asset1' }, attr: { alt: '__wf_reserved_decorative' } }),
          el('c', 'Image', [], { attr: { src: '/relative.jpg', alt: '__wf_reserved_inherit' } })
        ],
        { assets: [{ _id: 'asset1', cdnUrl: 'https://cdn.test/b.png' }] }
      )
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.blocks).toEqual([
      {
        kind: 'container',
        primitive: 'stack',
        children: [
          { kind: 'image', url: 'https://x.test/a.jpg', alt: 'A path' },
          { kind: 'image', url: 'https://cdn.test/b.png', alt: '', decorative: true }
        ]
      }
    ]);
    // One that names no picture on the web is left out and counted.
    expect(r.skipped).toEqual({ image: 1 });
  });

  it('reads a rich text figure as its picture and caption, and counts a background the copy can’t give', () => {
    const r = readWebflow(
      payload(
        [
          el('s', 'Section', ['rt', 'hero', 'band']),
          el('rt', 'RichText', ['fig']),
          { _id: 'fig', tag: 'figure', classes: [], children: ['d', 'cap'], data: { tag: 'figure' } },
          { _id: 'd', tag: 'div', classes: [], children: ['img'], data: { tag: 'div' } },
          { _id: 'img', tag: 'img', classes: [], children: [], data: { tag: 'img', attr: { src: 'https://x.test/a.jpg', alt: 'A path' } } },
          { _id: 'cap', tag: 'figcaption', classes: [], children: ['ct'], data: { tag: 'figcaption' } },
          text('ct', 'The path in spring'),
          { ...el('hero', 'Block'), classes: ['hero'] },
          // Its only image names no picture, but it shows one of its own.
          { ...el('band', 'Block', ['bi']), classes: ['band'] },
          el('bi', 'Image', [], { attr: { src: '/relative.jpg' } })
        ],
        {
          styles: [
            { _id: 'hero', name: 'Hero', comb: '', styleLess: 'background-image: @img_gone; padding-top: 8px' },
            { _id: 'band', name: 'Band', comb: '', styleLess: "background-image: url('https://x.test/band.jpg')" }
          ]
        }
      )
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.blocks).toEqual([
      {
        kind: 'container',
        primitive: 'stack',
        children: [
          {
            kind: 'container',
            primitive: 'stack',
            children: [
              {
                kind: 'container',
                primitive: 'stack',
                children: [
                  { kind: 'container', primitive: 'stack', children: [{ kind: 'image', url: 'https://x.test/a.jpg', alt: 'A path' }] },
                  { kind: 'paragraph', text: 'The path in spring' }
                ]
              }
            ]
          },
          { kind: 'container', primitive: 'stack', name: 'Hero', styles: { paddingBlockStart: '8px' }, children: [] },
          {
            kind: 'container',
            primitive: 'stack',
            name: 'Band',
            background: { url: 'https://x.test/band.jpg', size: 'tile' },
            emptied: true,
            children: []
          }
        ]
      }
    ]);
    expect(webflowImages(r.blocks)).toEqual(['https://x.test/a.jpg', 'https://x.test/band.jpg']);
    expect(r.skipped).toEqual({ image: 2 });
    // Kept for its picture alone: without it, it goes too, rather than adding an empty box.
    const placed = placeWebflowImages(r.blocks, (url) => (url === 'https://x.test/band.jpg' ? undefined : 'a_1'));
    const [section] = placed.blocks as Array<Extract<WebflowBlock, { kind: 'container' }>>;
    expect(section.children.map((c) => (c.kind === 'container' ? (c.name ?? 'unnamed') : c.kind))).toEqual(['unnamed', 'Hero']);
    expect(placed.missing).toBe(1);
  });

  it('refuses a copy whose pictures would take more changes than a paste makes', () => {
    const images = (n: number) =>
      payload(Array.from({ length: n }, (_, i) => el(`i${i}`, 'Image', [], { attr: { src: `https://x.test/${i}.jpg` } })));
    expect(readWebflow(images(119)).ok).toBe(true);
    expect(readWebflow(images(120)).ok).toBe(false);
  });
});

/** A library image as the paste's import adds one. */
const photo = (id: string): AssetRecord => ({
  id,
  name: 'Garden',
  file: `static/assets/garden-${id}.jpg`,
  mime: 'image/jpeg',
  bytes: 10,
  width: 1600,
  height: 1067,
  hash: `h-${id}`,
  kind: 'image',
  createdAt: 'now'
});

describe('inserting a pasted section’s styles and pictures (#5389)', () => {
  /** The home page with the fixture's picture in the library, as the paste imports it before inserting. */
  function withPicture() {
    const { state, owner, at } = homePage();
    return { state: applyOperations(state, [{ type: 'asset.add', asset: photo('a_garden') }]).state, owner, at };
  }

  it('starts each element with its class’s styles, as its own, which change like any other style', () => {
    const { state, owner, at } = homePage();
    const r = readWebflow(FIXTURE);
    if (!r.ok) throw new Error(r.error);
    const out = applyOperations(state, webflowOps(state, at, placeWebflowImages(r.blocks, none).blocks, 'n_webflowroot'));
    expect(introducedDiagnostics(validateState(state), validateState(out.state)).filter(blocksSaving)).toEqual([]);
    const nodes = out.state.pages[owner.id].nodes;
    // Beside the Stack's own (its layout and gap), as Insert makes one.
    expect((nodes.n_webflowroot as ElementNode).styles?.base).toMatchObject({
      layout: 'stack',
      paddingBlockStart: '96px',
      paddingBlockEnd: '96px',
      background: 'hsla(120, 30%, 95%, 1.00)'
    });
    const grid = Object.values(nodes).find((n): n is ElementNode => n.kind === 'element' && n.name === 'Services Grid')!;
    expect(grid.styles?.base).toMatchObject({ layout: 'grid', gridTemplate: '1fr 1fr', columnGap: '24px' });
    const h1 = Object.values(nodes).find((n): n is TextNode => n.kind === 'text' && n.tag === 'h1')!;
    expect(h1.styles?.base).toEqual({ textStyle: { token: 'text.h1' }, fontSize: '56px', lineHeight: '1.1' });
    // The Inspector's change takes the pasted value's place; how it was pasted is kept as how it started.
    const edited = applyOperations(out.state, [
      { type: 'node.setStyle', owner, nodeId: grid.id, scope: 'base', property: 'columnGap', value: '40px' },
      { type: 'node.setStyle', owner, nodeId: h1.id, scope: 'base', property: 'fontSize', value: null }
    ]);
    const after = edited.state.pages[owner.id].nodes;
    expect((after[grid.id] as ElementNode).styles?.base?.columnGap).toBe('40px');
    expect((after[grid.id] as ElementNode).startStyles?.base?.columnGap).toBe('24px');
    expect((after[h1.id] as TextNode).styles?.base).toEqual({ textStyle: { token: 'text.h1' }, lineHeight: '1.1' });
  });

  it('leaves out a style the project would refuse rather than refusing the paste', () => {
    const { state, owner, at } = homePage();
    const blocks: WebflowBlock[] = [
      {
        kind: 'container',
        primitive: 'stack',
        styles: { color: 'var(--so-color-nowhere)', gap: { token: 'space.nowhere' }, paddingBlockStart: '8px' },
        children: []
      }
    ];
    // A spacing token is a value the gap control takes: only the project knows it has none of that name.
    expect(stylesFor('element', { gap: { token: 'space.nowhere' } })).toEqual({ gap: { token: 'space.nowhere' } });
    const out = applyOperations(state, webflowOps(state, at, blocks, 'n_webflowroot'));
    const base = (out.state.pages[owner.id].nodes.n_webflowroot as ElementNode).styles?.base;
    expect(base).toMatchObject({ paddingBlockStart: '8px', gap: { token: 'space.md' } });
    expect(base?.color).toBeUndefined();
  });

  it('shows each picture by the library image it became, with its alt text, and a background picture as its layer', () => {
    const { state, owner, at } = withPicture();
    const blocks: WebflowBlock[] = [
      {
        kind: 'container',
        primitive: 'stack',
        background: { url: GARDEN, size: 'contain', repeat: 'no-repeat' },
        styles: { background: '#eee' },
        children: [
          { kind: 'image', url: GARDEN, alt: 'A walled garden', name: 'Garden photo', styles: { radius: '8px' } },
          { kind: 'image', url: GARDEN, alt: '', decorative: true },
          { kind: 'image', url: 'https://x.test/gone.jpg', alt: '' },
          { kind: 'container', primitive: 'row', children: [{ kind: 'image', url: 'https://x.test/gone.jpg', alt: '' }] },
          { kind: 'container', primitive: 'row', background: { url: 'https://x.test/gone.jpg', size: 'cover' }, children: [] },
          // A banner whose own picture came keeps it when the picture inside it didn't; one whose pictures both failed goes.
          {
            kind: 'container',
            primitive: 'stack',
            name: 'Banner',
            background: { url: GARDEN, size: 'cover' },
            children: [{ kind: 'image', url: 'https://x.test/gone.jpg', alt: '' }]
          },
          {
            kind: 'container',
            primitive: 'stack',
            background: { url: 'https://x.test/gone.jpg', size: 'cover' },
            children: [{ kind: 'image', url: 'https://x.test/gone.jpg', alt: '' }]
          }
        ]
      }
    ];
    const placed = placeWebflowImages(blocks, (url) => (url === GARDEN ? 'a_garden' : undefined));
    // The image left out four times, and the background twice; the row that held only a missing image goes with it.
    expect(placed.missing).toBe(6);
    const out = applyOperations(state, webflowOps(state, at, placed.blocks, 'n_webflowroot'));
    expect(introducedDiagnostics(validateState(state), validateState(out.state)).filter(blocksSaving)).toEqual([]);
    const nodes = out.state.pages[owner.id].nodes;
    const root = nodes.n_webflowroot as ElementNode;
    expect(root.styles?.base).toMatchObject({
      background: '#eee',
      backgroundImage: { layers: [{ type: 'image', assetId: 'a_garden', size: 'contain' }] }
    });
    const [first, second, row, banner] = root.children.map((id) => nodes[id]);
    expect(root.children).toHaveLength(4);
    expect(banner).toMatchObject({ kind: 'element', name: 'Banner', children: [] });
    expect((banner as ElementNode).styles?.base?.backgroundImage).toEqual({ layers: [{ type: 'image', assetId: 'a_garden' }] });
    expect(first).toMatchObject({ kind: 'image', name: 'Garden photo', image: { assetId: 'a_garden', alt: 'A walled garden' } });
    expect((first as ImageNode).styles?.base).toEqual({ radius: '8px' });
    expect(second).toMatchObject({ kind: 'image', image: { assetId: 'a_garden', alt: '', decorative: true } });
    // Its colour stays when its picture couldn't come.
    expect(row).toMatchObject({ kind: 'element', children: [] });
    expect((row as ElementNode).styles?.base?.backgroundImage).toBeUndefined();
  });

  it('exports pages that show the project’s own copy of each picture, and nothing from Webflow’s servers', () => {
    const { state, at } = withPicture();
    const r = readWebflow(FIXTURE);
    if (!r.ok) throw new Error(r.error);
    const placed = placeWebflowImages(r.blocks, (url) => (url === GARDEN ? 'a_garden' : undefined));
    expect(placed.missing).toBe(0);
    const out = applyOperations(state, webflowOps(state, at, placed.blocks));
    const files = generateProject(out.state, { instrument: false });
    const all = [...files.values()].map((f) => (typeof f === 'string' ? f : Buffer.from(f).toString('utf8'))).join('\n');
    expect(all).toContain('garden-a_garden');
    for (const left of ['webflow', 'website-files.com', 's3.amazonaws.com']) expect(all.toLowerCase()).not.toContain(left);
    // The section's styles are ordinary CSS in the exported site.
    expect(all).toMatch(/padding-block-start:\s*96px/);
    expect(all).toMatch(/grid-template-columns:[^;]*1fr/);
    expect(all).toMatch(/column-gap:\s*24px/);
  });
});

describe('Webflow’s own flex layouts (#5389)', () => {
  it('lays an H Flex’s children out at the start on one line, and a V Flex’s at the start, unless the class says otherwise', () => {
    const r = readWebflow(
      payload(
        [
          el('s', 'Section', ['h', 'v', 'c']),
          el('h', 'HFlex', ['t1'], { tag: 'div' }),
          el('v', 'VFlex', ['t2'], { tag: 'div' }),
          { ...el('c', 'HFlex', ['t3'], { tag: 'div' }), classes: ['centred'] },
          text('t1', 'One'),
          text('t2', 'Two'),
          text('t3', 'Three')
        ],
        // Said without the display an H Flex has by its type.
        { styles: [{ _id: 'centred', name: 'Centred', comb: '', styleLess: 'align-items: center; flex-wrap: wrap;' }] }
      )
    );
    if (!r.ok) throw new Error(r.error);
    const [h, v, c] = (r.blocks[0] as Extract<WebflowBlock, { kind: 'container' }>).children;
    expect(h).toMatchObject({ primitive: 'row', styles: { align: 'start', wrap: false } });
    expect(v).toMatchObject({ primitive: 'stack', styles: { align: 'start' } });
    expect(c).toMatchObject({ primitive: 'row', styles: { layout: 'row', align: 'center', wrap: true } });
    const { state, owner, at } = homePage();
    const out = applyOperations(state, webflowOps(state, at, r.blocks, 'n_webflowroot'));
    const nodes = out.state.pages[owner.id].nodes;
    const [hn, vn, cn] = (nodes.n_webflowroot as ElementNode).children.map((id) => nodes[id] as ElementNode);
    expect(hn.styles?.base).toMatchObject({ layout: 'row', align: 'start', wrap: false });
    expect(vn.styles?.base).toMatchObject({ layout: 'stack', align: 'start' });
    expect(cn.styles?.base).toMatchObject({ layout: 'row', align: 'center', wrap: true });
  });
});
