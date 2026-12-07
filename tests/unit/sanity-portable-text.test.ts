/**
 * A Sanity document's text (Portable Text) edited from Builder (#4652): read as runs of words between the blocks kept as
 * they are, and written back against the blocks it was read from, so nothing the editor does not show is lost.
 */
import { describe, expect, it } from 'vitest';
import { readPortableText, writePortableText } from '../../src/main/sources/portable-text';
import { draftRichTextProblem, draftTextForm, draftTextOf, MAX_PT_BLOCKS, type DraftRichText } from '@shared/sanity-drafts';

type Pt = Record<string, unknown>;

const span = (key: string, text: string, marks: string[] = []) => ({ _type: 'span', _key: key, text, marks });
const block = (key: string, children: Pt[], more: Pt = {}) => ({
  _type: 'block',
  _key: key,
  style: 'normal',
  markDefs: [],
  children,
  ...more
});
const para = (key: string, text: string, more: Pt = {}) => block(key, [span(`${key}s`, text)], more);
const item = (key: string, text: string, level: number, listItem = 'bullet') => para(key, text, { listItem, level });

/** Keys made in order, so a test names the ones it expects. */
const keysFrom = (prefix = 'new') => {
  let n = 0;
  return () => `${prefix}${++n}`;
};

/** The text as the editor shows it, its boxes edited as text and read back. */
function edit(value: DraftRichText, change: (boxes: string[]) => string[]): DraftRichText {
  const boxes = change(value.runs.map(draftTextForm));
  return { runs: boxes.map(draftTextOf), kept: value.kept };
}

const roundTrip = (orig: Pt[], change: (boxes: string[]) => string[], keys = keysFrom()) => {
  const read = readPortableText(orig);
  expect(read).not.toBeNull();
  return writePortableText(orig, edit(read!, change), keys);
};

const image = { _type: 'image', _key: 'img', asset: { _ref: 'image-abc-200x100-png', _type: 'reference' }, alt: 'A heron' };
const code = { _type: 'code', _key: 'code', code: 'npm ci', language: 'sh' };
const callout = { _type: 'callout', _key: 'call', tone: 'warning', body: [{ deep: { deeper: true } }] };
const inline = block('inl', [span('inl1', 'Ask '), { _type: 'reference', _key: 'inl2', _ref: 'author-1' }, span('inl3', ' anything')]);

describe('reading a document’s text to edit', () => {
  it('splits its words into runs between the blocks kept as they are, with what each kept block is', () => {
    const read = readPortableText([para('a', 'Before'), image, para('b', 'Between'), code, callout, inline, para('c', 'After')]);
    expect(read).toEqual({
      runs: [
        [{ type: 'p', spans: [{ text: 'Before' }] }],
        [{ type: 'p', spans: [{ text: 'Between' }] }],
        [],
        [],
        [{ type: 'p', spans: [{ text: 'After' }] }]
      ],
      kept: [
        { key: 'img', label: 'Picture: A heron' },
        { key: 'code', label: 'Code (sh)' },
        { key: 'call', label: 'A “callout” block' },
        { key: 'inl', label: 'Words with something inline: Ask anything' }
      ]
    });
  });

  it('reads headings, quotes, marks, links and lists by their level', () => {
    const read = readPortableText([
      para('h', 'Title', { style: 'h1' }),
      para('q', 'Quoted', { style: 'blockquote' }),
      block(
        'm',
        [
          span('m1', 'Bold', ['strong']),
          span('m2', ' and '),
          span('m3', 'linked', ['l1']),
          span('m4', ' and '),
          span('m5', 'mail', ['l2'])
        ],
        {
          markDefs: [
            { _type: 'link', _key: 'l1', href: 'https://example.com/a' },
            { _type: 'link', _key: 'l2', href: 'mailto:hi@example.com' }
          ]
        }
      ),
      item('i1', 'One', 1),
      item('i2', 'Two', 2, 'number'),
      item('i3', 'Three', 3, 'number')
    ]);
    expect(read?.runs[0]).toEqual([
      { type: 'h2', spans: [{ text: 'Title' }] },
      { type: 'blockquote', spans: [{ text: 'Quoted' }] },
      {
        type: 'p',
        spans: [
          { text: 'Bold', strong: true },
          { text: ' and ' },
          { text: 'linked', link: { type: 'url', target: 'https://example.com/a' } },
          { text: ' and ' },
          { text: 'mail', link: { type: 'email', target: 'hi@example.com' } }
        ]
      },
      { type: 'ul', items: [[{ text: 'One' }]] },
      { type: 'ol', items: [[{ text: 'Two' }]], depth: 1 },
      { type: 'ol', items: [[{ text: 'Three' }]], depth: 2 }
    ]);
  });

  it('keeps as it is a block of words the editor’s text form would not give back exactly', () => {
    const read = readPortableText([para('a', 'Plain'), para('nb', ' x ')]);
    expect(read?.kept).toEqual([{ key: 'nb', label: 'Words with something inline: x' }]);
    expect(read?.runs).toEqual([[{ type: 'p', spans: [{ text: 'Plain' }] }], []]);
  });

  it('reads an absent text as one empty run', () => {
    expect(readPortableText(undefined)).toEqual({ runs: [[]], kept: [] });
    expect(readPortableText(null)).toEqual({ runs: [[]], kept: [] });
  });

  it('refuses a damaged text rather than reading part of it', () => {
    for (const bad of [
      'words',
      [{ _key: 'a' }],
      [{ _type: 'block', _key: 'a', children: 'nope' }],
      [{ _type: 'block', children: [span('s', 'no key')] }],
      [para('a', 'One'), para('a', 'Same key')],
      [block('a', [span('s', 'x'), span('s', 'y')])],
      [block('a', [span('s', 'x', ['m'])], { markDefs: [{ _key: 'm', href: 'https://example.com' }] })],
      [block('a', [{ _type: 'span', _key: 's', text: 7 }])],
      [block('a', [{ _type: 'span', _key: 's', text: 'x', marks: [1] }])]
    ])
      expect(readPortableText(bad)).toBeNull();
  });

  it('refuses a text beyond its bounds without walking it', () => {
    const many = Array.from({ length: MAX_PT_BLOCKS + 1 }, (_, i) => para(`k${i}`, `Line ${i}`));
    expect(readPortableText(many)).toBeNull();
    const wide = [
      block(
        'w',
        Array.from({ length: 50_001 }, (_, i) => span(`s${i}`, 'x'))
      )
    ];
    expect(readPortableText(wide)).toBeNull();
    expect(readPortableText([para('big', 'x'.repeat(1_000_001))])).toBeNull();
  });
});

describe('writing an edited text back', () => {
  it('writes back exactly what Sanity held when nothing is changed', () => {
    const orig = [
      para('e0', ''),
      para('a', 'One  with   spaces ', { custom: { kept: true } }),
      para('e1', ''),
      image,
      block('u', [span('u1', 'Under', ['underline']), span('u2', ' and '), span('u3', 'noted', ['n1'])], {
        markDefs: [{ _type: 'comment', _key: 'n1', text: 'Check this' }]
      }),
      code,
      item('i1', 'Deep', 8),
      callout
    ];
    expect(roundTrip(orig, (b) => b)).toEqual(orig);
  });

  it('keeps a changed paragraph’s key, fields and the marks it does not edit over the words still there', () => {
    const orig = [
      block(
        'a',
        [
          span('a1', 'Visit '),
          span('a2', 'our garden', ['underline', 'h1']),
          span('a3', ' soon, said '),
          span('a4', 'the author', ['ref1'])
        ],
        {
          markDefs: [
            { _type: 'highlight', _key: 'h1', colour: 'yellow' },
            { _type: 'internalLink', _key: 'ref1', reference: { _ref: 'author-1', _type: 'reference' } }
          ],
          custom: 'kept'
        }
      ),
      para('b', 'Untouched')
    ];
    const out = roundTrip(orig, ([box]) => [box.replace('Visit', 'Come and visit').replace('soon', 'this spring')]);
    expect(out).toEqual([
      {
        _type: 'block',
        _key: 'a',
        style: 'normal',
        custom: 'kept',
        markDefs: [
          { _type: 'highlight', _key: 'h1', colour: 'yellow' },
          { _type: 'internalLink', _key: 'ref1', reference: { _ref: 'author-1', _type: 'reference' } }
        ],
        children: [
          { _key: 'new1', _type: 'span', marks: [], text: 'Come and visit ' },
          { _key: 'a2', _type: 'span', marks: ['underline', 'h1'], text: 'our garden' },
          { _key: 'new2', _type: 'span', marks: [], text: ' this spring, said ' },
          { _key: 'a4', _type: 'span', marks: ['ref1'], text: 'the author' }
        ]
      },
      orig[1]
    ]);
  });

  it('drops an annotation’s definition when the words it marked are gone', () => {
    const orig = [
      block('a', [span('a1', 'Keep this. '), span('a2', 'Drop this.', ['h1'])], { markDefs: [{ _type: 'highlight', _key: 'h1' }] })
    ];
    const out = roundTrip(orig, () => ['Keep this.']);
    expect(out).toEqual([
      {
        _type: 'block',
        _key: 'a',
        style: 'normal',
        markDefs: [],
        children: [{ _key: 'new1', _type: 'span', marks: [], text: 'Keep this.' }]
      }
    ]);
  });

  it('gives a block edited beside a new one its own key and marks, not the new one', () => {
    const orig = [block('a', [span('a1', 'Alpha', ['h1'])], { markDefs: [{ _type: 'highlight', _key: 'h1' }] }), para('b', 'Closing')];
    const out = roundTrip(orig, () => ['123\n\nAlpha revised\n\nClosing'])!;
    expect(out.map((b) => b._key)).toEqual(['new1', 'a', 'b']);
    expect(out[1]).toMatchObject({
      markDefs: [{ _type: 'highlight', _key: 'h1' }],
      children: [
        { text: 'Alpha', marks: ['h1'] },
        { text: ' revised', marks: [] }
      ]
    });
    expect(out[2]).toBe(orig[1]);
  });

  it('keeps the untouched one of two blocks that read the same when the other is edited', () => {
    const orig = [
      block('a', [span('a1', 'Read more', ['x'])], { markDefs: [{ _type: 'note', _key: 'x' }] }),
      block('b', [span('b1', 'Read more', ['y'])], { markDefs: [{ _type: 'note', _key: 'y' }] })
    ];
    const out = roundTrip(orig, () => ['Read the guide\n\nRead more'])!;
    expect(out[0]._key).toBe('a');
    expect(out[1]).toBe(orig[1]);
  });

  it('writes new blocks with keys of their own, and links as their definitions', () => {
    const out = roundTrip([para('a', 'First')], ([box]) => [
      `${box}\n\n## A **bold** [link](https://example.com/x) and [mail](mailto:hi@example.com)\n\n> Quoted\n\n- One\n  1. Two`
    ])!;
    expect(out[0]).toEqual(para('a', 'First'));
    expect(out.slice(1)).toEqual([
      {
        _type: 'block',
        _key: 'new1',
        style: 'h2',
        markDefs: [
          { _type: 'link', _key: 'new2', href: 'https://example.com/x' },
          { _type: 'link', _key: 'new3', href: 'mailto:hi@example.com' }
        ],
        children: [
          { _key: 'new4', _type: 'span', marks: [], text: 'A ' },
          { _key: 'new5', _type: 'span', marks: ['strong'], text: 'bold' },
          { _key: 'new6', _type: 'span', marks: [], text: ' ' },
          { _key: 'new7', _type: 'span', marks: ['new2'], text: 'link' },
          { _key: 'new8', _type: 'span', marks: [], text: ' and ' },
          { _key: 'new9', _type: 'span', marks: ['new3'], text: 'mail' }
        ]
      },
      {
        _type: 'block',
        _key: 'new10',
        style: 'blockquote',
        markDefs: [],
        children: [{ _key: 'new11', _type: 'span', marks: [], text: 'Quoted' }]
      },
      {
        _type: 'block',
        _key: 'new12',
        style: 'normal',
        listItem: 'bullet',
        level: 1,
        markDefs: [],
        children: [{ _key: 'new13', _type: 'span', marks: [], text: 'One' }]
      },
      {
        _type: 'block',
        _key: 'new14',
        style: 'normal',
        listItem: 'number',
        level: 2,
        markDefs: [],
        children: [{ _key: 'new15', _type: 'span', marks: [], text: 'Two' }]
      }
    ]);
  });

  it('keeps a link’s own definition where its words are still there', () => {
    const orig = [
      block('a', [span('a1', 'See '), span('a2', 'the map', ['l1']), span('a3', ' here')], {
        markDefs: [{ _type: 'link', _key: 'l1', href: 'https://example.com/map', blank: true }]
      })
    ];
    const out = roundTrip(orig, ([box]) => [box.replace('See', 'Please see')])!;
    expect(out[0].markDefs).toEqual([{ _type: 'link', _key: 'l1', href: 'https://example.com/map', blank: true }]);
    expect(out[0].children).toEqual([
      { _key: 'new1', _type: 'span', marks: [], text: 'Please see ' },
      { _key: 'a2', _type: 'span', marks: ['l1'], text: 'the map' },
      { _key: 'a3', _type: 'span', marks: [], text: ' here' }
    ]);
  });

  it('keeps a heading’s own style while it still reads as the same heading, and a list item’s kind', () => {
    const orig = [para('h', 'Title', { style: 'h1' }), para('s', 'Small', { style: 'h6' }), item('i', 'Step', 1, 'roman')];
    const out = roundTrip(orig, () => ['## Title now\n\n### Small\n\n- Step one'])!;
    expect(out.map((b) => [b._key, b.style, b.listItem, b.level])).toEqual([
      ['h', 'h1', undefined, undefined],
      ['s', 'h3', undefined, undefined],
      ['i', 'normal', 'roman', 1]
    ]);
  });

  it('writes nested lists by level, clamped to level 8', () => {
    const lines = Array.from({ length: 10 }, (_, i) => `${'  '.repeat(i)}- L${i}`).join('\n');
    const out = roundTrip([], () => [lines])!;
    expect(out.map((b) => b.level)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 8, 8]);
  });

  it('writes a list item at the depth the author sees when a block put in beside it changes how its level reads', () => {
    const orig = [item('a', 'A', 1), item('b', 'B', 4)];
    // B reads at the second level, after A: C goes in at the second level, before it.
    const out = roundTrip(orig, () => ['- A\n  - C\n  - B'])!;
    expect(out.map((b) => [b._key, b.level])).toEqual([
      ['a', 1],
      ['new1', 2],
      ['b', 2]
    ]);
    expect(readPortableText(out)?.runs[0]).toEqual([
      { type: 'ul', items: [[{ text: 'A' }]] },
      { type: 'ul', items: [[{ text: 'C' }], [{ text: 'B' }]], depth: 1 }
    ]);
  });

  it('keeps the blocks it does not edit as they are, where they are, while the words around them change', () => {
    const orig = [para('a', 'Intro'), image, para('b', 'Middle'), callout, para('c', 'End')];
    const out = roundTrip(orig, () => ['Intro, longer', '', 'End\n\nMore'])!;
    expect(out.map((b) => b._key)).toEqual(['a', 'img', 'call', 'c', 'new2']);
    expect(out[1]).toBe(image);
    expect(out[2]).toBe(callout);
  });

  it('writes a text into a document that has none', () => {
    const out = writePortableText(undefined, { runs: [draftTextOf('Hello')], kept: [] }, keysFrom());
    expect(out).toEqual([
      { _type: 'block', _key: 'new1', style: 'normal', markDefs: [], children: [{ _key: 'new2', _type: 'span', marks: [], text: 'Hello' }] }
    ]);
    expect(writePortableText(undefined, { runs: [[]], kept: [] })).toEqual([]);
  });

  it('refuses an edit of another layout of kept blocks, or one holding what the words of Portable Text do not', () => {
    const orig = [para('a', 'Intro'), image, para('b', 'End')];
    expect(writePortableText(orig, { runs: [[], []], kept: [{ key: 'other', label: 'Picture' }] })).toBeNull();
    expect(writePortableText(orig, { runs: [[]], kept: [] })).toBeNull();
    const table = draftTextOf('| a | b |\n| --- | --- |\n| 1 | 2 |');
    expect(writePortableText(orig, { runs: [table, []], kept: [{ key: 'img', label: 'Picture' }] })).toBeNull();
    expect(writePortableText('not a text', { runs: [[]], kept: [] })).toBeNull();
  });

  it('refuses a result beyond the bounds', () => {
    const lines = Array.from({ length: MAX_PT_BLOCKS + 1 }, (_, i) => `Line ${i}`).join('\n\n');
    expect(writePortableText([], { runs: [draftTextOf(lines)], kept: [] })).toBeNull();
  });

  it('writes a large text with one change quickly', () => {
    const orig = Array.from({ length: MAX_PT_BLOCKS }, (_, i) => para(`k${i}`, `Paragraph ${i} of the long text.`));
    const started = performance.now();
    const out = roundTrip(orig, ([box]) => [box.replace('Paragraph 1000 of', 'Paragraph one thousand of')])!;
    expect(performance.now() - started).toBeLessThan(5000);
    expect(out).toHaveLength(MAX_PT_BLOCKS);
    expect(out[1000]._key).toBe('k1000');
    expect(out.filter((b, i) => b !== orig[i])).toHaveLength(1);
  });
});

describe('checking an edited text', () => {
  it('names what the words of Portable Text cannot hold, and how much is too much', () => {
    const one = (text: string) => draftRichTextProblem({ runs: [draftTextOf(text)], kept: [] });
    expect(one('Words, **bold**, and [a link](https://example.com)')).toBeNull();
    expect(one('- [x] Done')).toMatch(/checklists/);
    expect(one('```\ncode\n```')).toMatch(/code in Sanity Studio/);
    expect(one('---')).toMatch(/rules/);
    expect(draftRichTextProblem({ runs: [[], []], kept: [] })).toMatch(/could not be read/);
    expect(
      draftRichTextProblem({ runs: [[{ type: 'p', spans: [{ text: 'x', link: { type: 'page', target: 'home' } }] }]], kept: [] })
    ).toMatch(/web address/);
    const many = Array.from({ length: MAX_PT_BLOCKS + 1 }, () => ({ type: 'p' as const, spans: [{ text: 'x' }] }));
    expect(draftRichTextProblem({ runs: [many], kept: [] })).toMatch(/too long/);
  });
});
