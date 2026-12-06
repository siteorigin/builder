/**
 * A code section's `outline` (src/shared/section-outline.ts, #3807): what the loader refuses before anything reads
 * one, and the managed design one stands for.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, OutlineNode, SectionOutline } from '@shared/types';
import { findTheme } from '@catalogue/index';
import { outlineProblems, outlineTree } from '@shared/section-outline';

const faq = () => structuredClone(findTheme('foundation')!.components.find((c) => c.componentId === 'faq.list')!);
const problems = (outline: unknown, change: (def: ComponentDefinition) => void = () => {}) => {
  const def = faq();
  change(def);
  return outlineProblems({ ...def, outline });
};
/** A link property of its own, `go`, for the cases that need a destination. */
const withLink = (d: ComponentDefinition) =>
  (d.properties.go = { type: 'link', label: 'Go', default: { type: 'none', target: '' } } as ComponentDefinition['properties'][string]);
const root = (children: OutlineNode[]): SectionOutline => ({ root: { kind: 'element', id: 'root', tag: 'section', children } });
const repeat = (children: OutlineNode[]): OutlineNode => ({ kind: 'repeat', id: 'rows', list: 'items', children });

describe('the outline a code section declares', () => {
  it('takes Foundation’s', () => {
    expect(problems(faq().outline)).toEqual([]);
    expect(problems(undefined)).toEqual([]);
  });

  it.each<[string, unknown, RegExp, ((def: ComponentDefinition) => void)?]>([
    ['a managed design’s', root([]), /only a code component/, (d) => (d.kind = 'managed')],
    [
      'one on a section with slots',
      root([]),
      /component with slots/,
      (d) => (d.slots = { content: { label: 'Content' } } as ComponentDefinition['slots'])
    ],
    ['no object', [], /must be an object with a root node/],
    ['an unknown key', { ...root([]), style: 'x' }, /unknown key “style”/],
    ['buttonsOnly not true', { ...root([]), buttonsOnly: false }, /buttonsOnly is true or left out/],
    ['a node of no kind', { root: { kind: 'image', id: 'pic' } }, /of no kind an outline has/],
    ['an ID that is not one', root([{ kind: 'text', id: '1 two', tag: 'p', text: 'Hi' }]), /no usable ID/],
    ['two nodes with one ID', root([{ kind: 'text', id: 'root', tag: 'p', text: 'Hi' }]), /two nodes have the ID “root”/],
    ['a key a node does not have', root([{ kind: 'text', id: 't', tag: 'p', text: 'Hi', html: '<b>' } as never]), /unknown key “html”/],
    [
      'an element no outline has',
      root([{ kind: 'element', id: 'e', tag: 'iframe', children: [] } as never]),
      /tag is not one an element has/
    ],
    ['text in a tag text has not', root([{ kind: 'text', id: 't', tag: 'a', text: 'Hi' } as never]), /tag is not one text has/],
    [
      'a tag chosen by a property that is not a choice of text tags',
      root([{ kind: 'text', id: 't', tag: { $prop: 'heading' }, text: 'Hi' }]),
      /tag reads no choice of text tags/
    ],
    ['empty words', root([{ kind: 'text', id: 't', tag: 'p', text: ' ' }]), /text is empty or longer/],
    ['too many words', root([{ kind: 'text', id: 't', tag: 'p', text: 'x'.repeat(201) }]), /text is empty or longer/],
    [
      'a property the component has not',
      root([{ kind: 'text', id: 't', tag: 'p', text: { $prop: 'nope' } }]),
      /which is not one of the component’s properties/
    ],
    [
      'a field of what is not an object',
      root([{ kind: 'text', id: 't', tag: 'p', text: { $prop: 'heading', field: 'x' } }]),
      /which is not an object/
    ],
    [
      'a binding with more to it',
      root([{ kind: 'text', id: 't', tag: 'p', text: { $prop: 'heading', fallback: 'x' } as never }]),
      /“\$prop” and an optional “field”/
    ],
    ['an item outside a repeat', root([{ kind: 'text', id: 't', tag: 'p', text: { $item: 'question' } }]), /outside a repeat/],
    [
      'an item field the list has not',
      root([repeat([{ kind: 'text', id: 't', tag: 'p', text: { $item: 'nope' } }])]),
      /“items” items do not have/
    ],
    ['a repeat over what is not a list', root([{ kind: 'repeat', id: 'r', list: 'heading', children: [] }]), /not a list property/],
    [
      'a repeat inside a repeat',
      root([repeat([{ kind: 'repeat', id: 'inner', list: 'items', children: [] }])]),
      /repeats inside another repeat/
    ],
    [
      'a link of no appearance',
      root([{ kind: 'link', id: 'l', link: { $prop: 'go' }, label: 'Go', appearance: 'loud' } as never]),
      /appearance is not one a link has/,
      withLink
    ],
    [
      'a link to words',
      root([{ kind: 'link', id: 'l', link: { $prop: 'heading' }, label: 'Go', appearance: 'text' }]),
      /link reads a string, not link/
    ],
    [
      'a card going to words',
      root([{ kind: 'element', id: 'e', tag: 'div', link: { $prop: 'heading' }, children: [] }]),
      /link reads a string, not link/
    ],
    [
      'words from a destination',
      root([{ kind: 'text', id: 't', tag: 'p', text: { $prop: 'go' } }]),
      /text reads a link, not string or number or enum/,
      withLink
    ],
    [
      'a click that reads no choice of what it does',
      root([{ kind: 'element', id: 'e', tag: 'div', action: { $prop: 'headingLevel' }, children: [] }]),
      /action reads no choice it can use/
    ],
    [
      'rich text from a destination',
      root([{ kind: 'rich', id: 'r', text: { $prop: 'go' } }]),
      /text reads a link, not richtext or string/,
      withLink
    ],
    [
      'a tag chosen from options that are not choices',
      root([{ kind: 'text', id: 't', tag: { $prop: 'headingLevel' }, text: 'Hi' }]),
      /tag reads no choice of text tags/,
      (d) => ((d.properties.headingLevel as { options: unknown[] }).options = [null])
    ],
    [
      'a tag chosen from no options',
      root([{ kind: 'text', id: 't', tag: { $prop: 'headingLevel' }, text: 'Hi' }]),
      /tag reads no choice of text tags/,
      (d) => ((d.properties.headingLevel as { options: unknown[] }).options = [])
    ],
    [
      'an item field a collection’s rows do not carry',
      root([repeat([{ kind: 'text', id: 't', tag: 'p', text: { $item: '__proto__' } }])]),
      /“items” items do not have/,
      (d) => ((d.properties.items as { feed?: string }).feed = 'entries')
    ],
    [
      'one on a section that shows a table in full',
      root([]),
      /shows its table “rates” in full/,
      (d) => (d.properties.rates = { type: 'table', label: 'Rates', published: true } as never)
    ],
    ['rich text from words of its own', root([{ kind: 'rich', id: 'r', text: 'Hi' } as never]), /text is not a binding/],
    [
      'a flag not true',
      root([{ kind: 'text', id: 't', tag: 'p', text: 'Hi', itemHeading: 'yes' } as never]),
      /itemHeading is true or left out/
    ],
    [
      'a panel shown when chosen outside a repeat',
      root([{ kind: 'element', id: 'p', tag: 'div', shownWhenChosen: true, children: [] }]),
      /outside a repeat/
    ],
    ['no children', root([{ kind: 'element', id: 'e', tag: 'div' } as never]), /no list of children/]
  ])('refuses %s', (_what, outline, reason, change) => {
    const found = problems(outline, change);
    expect(found.length, JSON.stringify(found)).toBeGreaterThan(0);
    expect(found[0]).toMatch(reason);
  });

  it('takes plain words shown as rich text, and an outline of the buttons alone beside a table shown in full', () => {
    expect(problems(root([{ kind: 'rich', id: 'r', text: { $prop: 'lead' } }]))).toEqual([]);
    const table = (d: ComponentDefinition) => (d.properties.rates = { type: 'table', label: 'Rates', published: true } as never);
    expect(problems({ ...root([]), buttonsOnly: true }, table)).toEqual([]);
    expect(problems(root([]), (d) => (d.properties.rates = { type: 'table', label: 'Rates' } as never))).toEqual([]);
  });

  it('refuses one too big or too deep to read, without reading all of it', () => {
    const wide = root(Array.from({ length: 450 }, (_, i) => ({ kind: 'text' as const, id: `t${i}`, tag: 'p' as const, text: 'Hi' })));
    expect(problems(wide)[0]).toMatch(/more than 400 nodes/);
    let deep: OutlineNode = { kind: 'text', id: 'leaf', tag: 'p', text: 'Hi' };
    for (let i = 0; i < 30; i++) deep = { kind: 'element', id: `e${i}`, tag: 'div', children: [deep] };
    expect(problems({ root: deep })[0]).toMatch(/deeper than 24/);
  });
});

describe('the design an outline stands for', () => {
  it('is the managed nodes it names, in its order, with what it says of each beyond them', () => {
    const outline: SectionOutline = root([
      { kind: 'text', id: 'heading', tag: { $prop: 'headingLevel' }, text: { $prop: 'heading' }, when: { $prop: 'heading' } },
      repeat([
        {
          kind: 'element',
          id: 'panel',
          tag: 'details',
          shownWhenChosen: true,
          children: [
            { kind: 'text', id: 'q', tag: 'h3', text: { $item: 'question' }, itemHeading: true, headingInMarkdownOnly: true },
            { kind: 'rich', id: 'a', text: { $item: 'answer' } }
          ]
        }
      ]),
      {
        kind: 'link',
        id: 'more',
        link: { $prop: 'heading' },
        label: 'More',
        appearance: 'text',
        unless: { $prop: 'lead' },
        itemHeading: true
      }
    ]);
    const { tree, flags } = outlineTree(outline);
    expect(tree.rootIds).toEqual(['root']);
    expect(tree.nodes).toEqual({
      root: { id: 'root', kind: 'element', tag: 'section', children: ['heading', 'rows', 'more'] },
      heading: { id: 'heading', kind: 'text', tag: { $prop: 'headingLevel' }, text: { $prop: 'heading' }, when: { $prop: 'heading' } },
      rows: { id: 'rows', kind: 'repeat', list: { $prop: 'items' }, children: ['panel'] },
      panel: { id: 'panel', kind: 'element', tag: 'details', children: ['q', 'a'] },
      q: { id: 'q', kind: 'text', tag: 'h3', text: { $item: 'question' } },
      a: { id: 'a', kind: 'text', tag: 'div', text: { $item: 'answer' }, rich: true },
      more: { id: 'more', kind: 'link', link: { $prop: 'heading' }, label: 'More', appearance: 'text', unless: { $prop: 'lead' } }
    });
    expect(Object.fromEntries(flags)).toEqual({
      panel: { shownWhenChosen: 'items' },
      q: { itemHeading: true, headingInMarkdownOnly: true },
      more: { itemHeading: true }
    });
    // Its nodes are its own: no binding of the declaration they came from is shared with them.
    const declared = new Set<unknown>();
    const collect = (v: unknown) => {
      if (!v || typeof v !== 'object') return;
      declared.add(v);
      for (const c of Object.values(v)) collect(c);
    };
    collect(outline);
    for (const node of Object.values(tree.nodes))
      for (const [key, value] of Object.entries(node))
        if (value && typeof value === 'object' && key !== 'children') expect(declared.has(value), `${node.id}.${key}`).toBe(false);
  });
});
