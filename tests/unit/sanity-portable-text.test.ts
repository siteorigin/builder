/**
 * A Sanity document's text (Portable Text) edited from Builder (#4652): read as runs of words between the blocks kept as
 * they are, and written back against the blocks it was read from, so nothing the editor does not show is lost.
 */
import { describe, expect, it } from 'vitest';
import { readPortableText, TextRefused, writePortableText } from '../../src/main/sources/portable-text';
import { draftRichTextProblem, draftTextForm, draftTextOf, MAX_PT_BLOCKS, type DraftRichText } from '@shared/sanity-drafts';
import type { LinkValue } from '@shared/types';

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
    expect(read?.kept).toEqual([{ key: 'nb', label: 'Words formatted in a way only Sanity Studio edits: x' }]);
    expect(read?.runs).toEqual([[{ type: 'p', spans: [{ text: 'Plain' }] }], []]);
  });

  it('writes the words beside a block kept for its formatting without touching it', () => {
    const orig = [para('a', 'Plain'), para('nb', '\u00a0x\u00a0'), para('c', 'After')];
    const before = structuredClone(orig);
    const out = roundTrip(orig, ([one, two]) => [`${one}, edited`, `${two}, edited`])!;
    expect(out.map((b) => b._key)).toEqual(['a', 'nb', 'c']);
    expect(out[1]).toEqual(before[1]);
    expect(out[0].children).toEqual([expect.objectContaining({ text: 'Plain, edited' })]);
    expect(out[2].children).toEqual([expect.objectContaining({ text: 'After, edited' })]);
  });

  it('reads code holding a long run of backticks', () => {
    const code = 'a`'.repeat(130_000);
    const read = readPortableText([para('a', 'Plain'), block('c', [span('c1', code, ['code'])])]);
    expect(read).toEqual({
      runs: [
        [
          { type: 'p', spans: [{ text: 'Plain' }] },
          { type: 'p', spans: [{ text: code, code: true }] }
        ]
      ],
      kept: []
    });
  });

  it('does not edit a text that, as the editor holds it, is beyond the bounds a reply is checked with', () => {
    // Each space moved out of the bold or italic before it doubles the spans.
    const wide = block(
      'w',
      Array.from({ length: 25_002 }, (_, i) => span(`s${i}`, 'x ', [i % 2 ? 'em' : 'strong']))
    );
    expect(readPortableText([wide])).toBeNull();
  });

  it('reads a list item whose level is not a number at the top level', () => {
    const odd = JSON.parse(JSON.stringify([para('a', 'Item', { listItem: 'bullet', level: { toString: null } })])) as Pt[];
    expect(readPortableText(odd)?.runs).toEqual([[{ type: 'ul', items: [[{ text: 'Item' }]] }]]);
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
      [block('a', [span('s', 'x')], { markDefs: [{ _type: 'link', href: 'https://example.com' }] })],
      [
        block('a', [span('s', 'x', ['m'])], {
          markDefs: [
            { _type: 'link', _key: 'm', href: 'https://a.example' },
            { _type: 'link', _key: 'm', href: 'https://b.example' }
          ]
        })
      ],
      [block('a', [{ _type: 'span', _key: 's', text: 7 }])],
      [block('a', [{ _type: 'span', _key: 's', text: 'x', marks: [1] }])]
    ])
      expect(readPortableText(bad)).toBeNull();
  });

  it('refuses a text beyond its bounds without walking it, and reads one at them', () => {
    const many = Array.from({ length: MAX_PT_BLOCKS + 1 }, (_, i) => para(`k${i}`, `Line ${i}`));
    expect(readPortableText(many.slice(0, MAX_PT_BLOCKS))).not.toBeNull();
    expect(readPortableText(many)).toBeNull();
    const atNodes = [
      block(
        'w',
        Array.from({ length: 49_999 }, (_, i) => span(`s${i}`, 'x'))
      )
    ];
    expect(readPortableText(atNodes)).not.toBeNull();
    // Each run of words within reach, together beyond it.
    expect(readPortableText([para('a', 'x'.repeat(500_000)), para('b', 'y'.repeat(500_001))])).toBeNull();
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

  it('keeps a mark over its words when words are put in among them', () => {
    const orig = [
      block('a', [span('a1', 'Before '), span('a2', 'red blue', ['u', 'r']), span('a3', ' after')], {
        markDefs: [{ _type: 'reference', _key: 'r', _ref: 'doc-1' }]
      })
    ];
    const out = roundTrip(orig, () => ['Changed red green blue ending'])!;
    const children = out[0].children as Pt[];
    expect(children.filter((c) => (c.marks as string[]).includes('r')).map((c) => c.text)).toEqual([
      expect.stringContaining('red'),
      expect.stringContaining('blue')
    ]);
    expect(children.filter((c) => (c.marks as string[]).includes('u')).every((c) => !(c.text as string).includes('green'))).toBe(true);
    expect(out[0].markDefs).toEqual([{ _type: 'reference', _key: 'r', _ref: 'doc-1' }]);
  });

  it('keeps every marked word of a paragraph when a long passage is put in before them and the last is changed', () => {
    const words = Array.from({ length: 30 }, (_, i) => span(`w${i}`, `word${i} `, ['u']));
    const out = roundTrip([block('a', words)], ([box]) => [`Intro${' and more'.repeat(2000)} ${box.replace('word29', 'word29!')}`])!;
    const marked = (out[0].children as Pt[])
      .filter((c) => (c.marks as string[]).includes('u'))
      .map((c) => c.text)
      .join(' ');
    expect(marked.match(/word\d+/g)).toEqual(Array.from({ length: 30 }, (_, i) => `word${i}`));
  });

  it('keeps a span’s marks in their order, and each link definition over its own words', () => {
    const orig = [
      block('a', [span('a1', 'Two links', ['l1', 'l2']), span('a2', ' and '), span('a3', 'one', ['l3']), span('a4', ' more', ['l4'])], {
        markDefs: [
          { _type: 'link', _key: 'l1', href: 'https://example.com/a' },
          { _type: 'link', _key: 'l2', href: 'https://example.com/b' },
          { _type: 'link', _key: 'l3', href: 'https://example.com/c' },
          { _type: 'link', _key: 'l4', href: 'https://example.com/c', blank: true }
        ]
      })
    ];
    const read = readPortableText(orig)!;
    const out = writePortableText(
      orig,
      edit(read, ([box]) => [`Now: ${box}`]),
      keysFrom()
    )!;
    expect(readPortableText(out)?.runs).toEqual(edit(read, ([box]) => [`Now: ${box}`]).runs);
    expect((out[0].children as Pt[]).map((c) => [c.text, c.marks])).toEqual([
      ['Now: ', []],
      ['Two links', ['l1', 'l2']],
      [' and ', []],
      ['one', ['l3']],
      [' more', ['l4']]
    ]);
    expect((out[0].markDefs as Pt[]).map((d) => d._key)).toEqual(['l1', 'l2', 'l3', 'l4']);
  });

  it('keeps the edited block its own key and marks when another is moved past it', () => {
    const orig = [
      block('a', [span('a1', 'Alpha', ['n'])], { markDefs: [{ _type: 'note', _key: 'n' }] }),
      para('b', 'Bravo'),
      para('c', 'Charlie')
    ];
    const out = roundTrip(orig, () => ['Alpha!\n\nCharlie\n\nBravo'])!;
    expect(out.map((b) => b._key)).toEqual(['a', 'c', 'b']);
    expect(out[0].children).toEqual([
      { _key: 'a1', _type: 'span', marks: ['n'], text: 'Alpha' },
      expect.objectContaining({ marks: [], text: '!' })
    ]);
  });

  it('keeps a mark on its own word, not the start of a longer one, and on part of a word changed around it', () => {
    const cat = block('a', [span('a1', 'cat', ['n']), span('a2', ' sleeps')], { markDefs: [{ _type: 'note', _key: 'n' }] });
    const longer = roundTrip([cat], () => ['catalog cat sleeps'])!;
    expect((longer[0].children as Pt[]).map((c) => [c.text, c.marks])).toEqual([
      ['catalog ', []],
      ['cat', ['n']],
      [' sleeps', []]
    ]);
    const inside = block('b', [span('b1', 'pre'), span('b2', 'cat', ['n']), span('b3', 'post')], {
      markDefs: [{ _type: 'note', _key: 'n' }]
    });
    const changed = roundTrip([inside], () => ['newcatend'])!;
    expect((changed[0].children as Pt[]).map((c) => [c.text, c.marks])).toEqual([
      ['new', []],
      ['cat', ['n']],
      ['end', []]
    ]);
  });

  it('keeps each block its own key when most of a long text is taken out', () => {
    const orig = Array.from({ length: MAX_PT_BLOCKS }, (_, i) => para(`k${i}`, `${i} is the line.`));
    const kept = orig.slice(0, 21).map((b) => `${(b.children as Pt[])[0].text as string}!`);
    const out = roundTrip(orig, () => [kept.join('\n\n')])!;
    expect(out.map((b) => b._key)).toEqual(orig.slice(0, 21).map((b) => b._key));
  });

  it('keeps the other links on words whose link changes, the new one shown, and none once the link is taken off', () => {
    const orig = [
      block('a', [span('a1', 'word', ['second', 'first'])], {
        markDefs: [
          { _type: 'link', _key: 'second', href: 'https://example.com/second' },
          { _type: 'link', _key: 'first', href: 'https://example.com/first' }
        ]
      })
    ];
    const moved = roundTrip(orig, ([box]) => [box.replace('/first', '/third')], keysFrom())!;
    expect((moved[0].children as Pt[]).map((c) => c.marks)).toEqual([['second', 'new1']]);
    expect(readPortableText(moved)?.runs[0]).toEqual([
      { type: 'p', spans: [{ text: 'word', link: { type: 'url', target: 'https://example.com/third' } }] }
    ]);
    const off = roundTrip(orig, () => ['word'])!;
    expect(off[0]).toMatchObject({ markDefs: [], children: [{ marks: [], text: 'word' }] });
  });

  it('never gives a new definition the name of a mark already there', () => {
    const orig = [block('a', [span('a1', 'old', ['key'])])];
    const names = ['key', 'fresh', 'span1'];
    const out = roundTrip(
      orig,
      () => ['[old](https://example.com)'],
      () => names.shift()!
    )!;
    expect(out[0].children).toEqual([{ _key: 'span1', _type: 'span', marks: ['key', 'fresh'], text: 'old' }]);
    expect(out[0].markDefs).toEqual([{ _type: 'link', _key: 'fresh', href: 'https://example.com' }]);
  });

  it('keeps a block whose definition is named as bold, italic or code', () => {
    const odd = block('a', [span('a1', 'bold?', ['strong'])], {
      markDefs: [{ _type: 'link', _key: 'strong', href: 'https://example.com' }]
    });
    expect(readPortableText([odd])?.kept).toEqual([{ key: 'a', label: 'Words formatted in a way only Sanity Studio edits: bold?' }]);
  });

  it('refuses an edit that would not read back as written, saying why', () => {
    expect(() => writePortableText([], { runs: [draftTextOf('[x](https://%20)')], kept: [] })).toThrow(TextRefused);
    expect(() => writePortableText([], { runs: [draftTextOf('[x](https://%20)')], kept: [] })).toThrow(/would not read back/);
  });

  it('writes beside a kept block whose inline object has fields of its own named as a span’s', () => {
    const product = block('p', [span('p1', 'Buy '), { _type: 'product', _key: 'p2', marks: { rating: 3 } }]);
    const out = roundTrip([para('a', 'Intro'), product], ([box, after]) => [`${box}, longer`, after])!;
    expect(out[1]).toBe(product);
    expect((out[0].children as Pt[]).map((c) => c.text).join('')).toBe('Intro, longer');
  });

  it('never splits a character written as two code units between spans', () => {
    const orig = [block('a', [span('a1', '\u{10400}', ['u'])])];
    const out = roundTrip(orig, () => ['\u{10401}'])!;
    // No lone half of a pair: every high unit followed by a low one, every low one after a high one.
    for (const c of out[0].children as Pt[])
      expect(c.text as string).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    expect((out[0].children as Pt[]).map((c) => c.text).join('')).toBe('\u{10401}');
  });

  it('keeps each block its own key when blocks are put in at the start and taken out at the end of a long text', () => {
    const orig = Array.from({ length: MAX_PT_BLOCKS }, (_, i) => para(`k${i}`, `${String(i).padStart(4, '0')} says words of its own.`));
    const added = Array.from({ length: 17 }, (_, i) => `New ${i} comes first.`);
    const kept = orig.slice(0, MAX_PT_BLOCKS - 17).map((b) => `${(b.children as Pt[])[0].text as string}!`);
    const out = roundTrip(orig, () => [[...added, ...kept].join('\n\n')])!;
    expect(out.slice(17).map((b) => b._key)).toEqual(orig.slice(0, MAX_PT_BLOCKS - 17).map((b) => b._key));
  });

  it('carries a mark on a whole word only to that word, not the start of a longer one', () => {
    const orig = [block('a', [span('a1', 'cat', ['u']), span('a2', ' naps')])];
    const out = roundTrip(orig, () => ['catalog naps'])!;
    expect((out[0].children as Pt[]).map((c) => [c.text, c.marks])).toEqual([['catalog naps', []]]);
  });

  it('keeps a mark on part of a word beside a letter written as two code units', () => {
    const orig = [block('a', [span('a1', '\u{10400}'), span('a2', 'cat', ['u']), span('a3', ' naps')])];
    const out = roundTrip(orig, () => ['scat naps'])!;
    expect((out[0].children as Pt[]).map((c) => [c.text, c.marks])).toEqual([
      ['s', []],
      ['cat', ['u']],
      [' naps', []]
    ]);
  });

  it('keeps a marked letter written as two code units whole in a paragraph too long to match word for word', () => {
    const many = ' w'.repeat(2100);
    const orig = [block('a', [span('a1', '\u{10400}', ['u']), span('a2', `a${many} end`)])];
    const out = roundTrip(orig, () => [`\u{10400}b${many} fin`])!;
    const children = out[0].children as Pt[];
    for (const c of children)
      expect(c.text as string).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    expect(children[0]).toMatchObject({ text: '\u{10400}', marks: ['u'] });
  });

  it('looks for a long marked stretch in only a few places', () => {
    const orig = [block('a', [span('a1', 'a'.repeat(50_000), ['u'])])];
    const started = performance.now();
    roundTrip(orig, () => [`b${'a'.repeat(100_000)}b`]);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('leaves a span whose link is already shown as it is, key and all', () => {
    const orig = [
      block('a', [span('a1', 'here', ['x', 'strong']), span('a2', ' now')], {
        markDefs: [{ _type: 'link', _key: 'x', href: 'https://example.com/x' }]
      })
    ];
    const out = roundTrip(orig, ([box]) => [`${box}!`])!;
    expect((out[0].children as Pt[])[0]).toEqual({ _key: 'a1', _type: 'span', marks: ['x', 'strong'], text: 'here' });
  });

  it('keeps as it is only the block with a link too long to edit here', () => {
    const long = `https://example.com/${'a'.repeat(9000)}`;
    const orig = [para('a', 'Editable'), block('l', [span('l1', 'far', ['f'])], { markDefs: [{ _type: 'link', _key: 'f', href: long }] })];
    const read = readPortableText(orig);
    expect(read?.kept.map((k) => k.key)).toEqual(['l']);
    expect(read?.runs[0]).toEqual([{ type: 'p', spans: [{ text: 'Editable' }] }]);
  });

  it('keeps the link a span shows last when it holds one link twice', () => {
    const orig = [
      block('a', [span('a1', 'here', ['x', 'y', 'x'])], {
        markDefs: [
          { _type: 'link', _key: 'x', href: 'https://example.com/x' },
          { _type: 'link', _key: 'y', href: 'https://example.com/y' }
        ]
      })
    ];
    const out = roundTrip(orig, ([box]) => [`${box}!`])!;
    expect(readPortableText(out)?.runs[0]).toEqual([
      { type: 'p', spans: [{ text: 'here', link: { type: 'url', target: 'https://example.com/x' } }, { text: '!' }] }
    ]);
  });

  it('keeps a paragraph moved to another place as it is', () => {
    const orig = [
      para('a', 'First'),
      block('b', [span('b1', 'Second, noted', ['n'])], { markDefs: [{ _type: 'note', _key: 'n' }] }),
      para('c', 'Third')
    ];
    const out = roundTrip(orig, () => ['First\n\nThird\n\nSecond, noted'])!;
    expect(out.map((b) => b._key)).toEqual(['a', 'c', 'b']);
    expect(out[2]).toBe(orig[1]);
  });

  it('pairs each block of a long changed stretch with its own when one is put in before them', () => {
    const orig = Array.from({ length: 250 }, (_, i) => para(`k${i}`, `Paragraph ${i} says something of its own.`));
    const out = roundTrip(orig, ([box]) => [`A new start\n\n${box.replace(/ says /g, ' now says ')}`])!;
    expect(out[0]._key).toBe('new1');
    expect(out.slice(1).map((b) => b._key)).toEqual(orig.map((b) => b._key));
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
    const words = (b: Pt) => (b.children as Pt[]).map((c) => c.text).join('');
    expect(out[0]._key).toBe('a');
    expect(words(out[0])).toBe('Read the guide');
    expect(out[0].markDefs).toEqual([{ _type: 'note', _key: 'x' }]);
    expect(out[1]).toBe(orig[1]);
    const mirrored = roundTrip(orig, () => ['Read more\n\nRead the guide'])!;
    expect(mirrored[0]).toBe(orig[0]);
    expect(mirrored[1]._key).toBe('b');
    expect(words(mirrored[1])).toBe('Read the guide');
    expect(mirrored[1].markDefs).toEqual([{ _type: 'note', _key: 'y' }]);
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
    const out = roundTrip(orig, ([box]) => [box.replace('See', 'Please see').replace('here', 'today')])!;
    expect(out[0].markDefs).toEqual([{ _type: 'link', _key: 'l1', href: 'https://example.com/map', blank: true }]);
    expect(out[0].children).toEqual([
      { _key: 'new1', _type: 'span', marks: [], text: 'Please see ' },
      { _key: 'a2', _type: 'span', marks: ['l1'], text: 'the map' },
      { _key: 'new2', _type: 'span', marks: [], text: ' today' }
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
    const before = structuredClone(orig);
    const out = roundTrip(orig, () => ['Intro, longer', '', 'End\n\nMore'])!;
    expect(out.map((b) => b._key)).toEqual(['a', 'img', 'call', 'c', 'new2']);
    expect(out[1]).toBe(image);
    expect(out[2]).toBe(callout);
    expect(orig).toEqual(before);
    expect(readPortableText(out)?.runs).toEqual([
      [{ type: 'p', spans: [{ text: 'Intro, longer' }] }],
      [],
      [
        { type: 'p', spans: [{ text: 'End' }] },
        { type: 'p', spans: [{ text: 'More' }] }
      ]
    ]);
  });

  it('writes a rewritten list item’s level within 1 to 8, whatever it held', () => {
    const odd = [para('a', 'No level', { listItem: 'bullet' }), item('b', 'Far', 999)];
    const out = roundTrip(odd, ([box]) => [box.replace('No level', 'Some level').replace('Far', 'Far off')])!;
    expect(out.map((b) => b.level)).toEqual([1, 2]);
  });

  it('writes a list item moved to the other kind of list as that kind, keeping its key', () => {
    const out = roundTrip([item('i', 'Step', 1)], () => ['1. Step'])!;
    expect(out.map((b) => [b._key, b.listItem, b.level])).toEqual([['i', 'number', 1]]);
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
    expect(() => writePortableText([], { runs: [draftTextOf(lines)], kept: [] })).toThrow(/too long/);
    // Words the editor does not show count too: a line of spaces it keeps.
    const blank = [para('sp', ' '.repeat(10))];
    expect(readPortableText(blank)).toEqual({ runs: [[]], kept: [] });
    expect(() => writePortableText(blank, { runs: [draftTextOf('x'.repeat(999_995))], kept: [] })).toThrow(/too long/);
    expect(writePortableText(blank, { runs: [draftTextOf('x'.repeat(999_990))], kept: [] })).not.toBeNull();
  });

  it('writes a large text with one change quickly', () => {
    const orig = Array.from({ length: MAX_PT_BLOCKS }, (_, i) => para(`k${i}`, `Paragraph ${i} of the long text.`));
    const started = performance.now();
    const out = roundTrip(orig, ([box]) => [box.replace('Paragraph 1000 of', 'Paragraph one thousand of')])!;
    expect(performance.now() - started).toBeLessThan(5000);
    expect(out).toHaveLength(MAX_PT_BLOCKS);
    expect(out[1000]._key).toBe('k1000');
    expect((out[1000].children as Pt[]).map((c) => c.text).join('')).toBe('Paragraph one thousand of the long text.');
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
    expect(draftRichTextProblem({ runs: [many.slice(1)], kept: [] })).toBeNull();
    const items = Array.from({ length: MAX_PT_BLOCKS + 1 }, () => [{ text: 'x' }]);
    expect(draftRichTextProblem({ runs: [[{ type: 'ul', items }]], kept: [] })).toMatch(/too long/);
    expect(
      draftRichTextProblem({ runs: [[{ type: 'p', spans: Array.from({ length: 50_000 }, () => ({ text: 'x' })) }]], kept: [] })
    ).toMatch(/too long/);
    const half = { type: 'p' as const, spans: [{ text: 'x'.repeat(500_001) }] };
    expect(draftRichTextProblem({ runs: [[half, half]], kept: [] })).toMatch(/too long/);
    // A link's address is words: anything else is not a text this wrote.
    const odd = { type: 'url', target: { toString: null } } as unknown as LinkValue;
    expect(draftRichTextProblem({ runs: [[{ type: 'p', spans: [{ text: 'x', link: odd }] }]], kept: [] })).toMatch(/web address/);
    const spanOf = (s: Record<string, unknown>) => draftRichTextProblem({ runs: [[{ type: 'p', spans: [s as never] }]], kept: [] });
    expect(spanOf({ text: 'x', strong: {} })).toMatch(/could not be read/);
    expect(spanOf({ text: 'x', underline: true })).toMatch(/could not be read/);
    expect(spanOf({ text: 'x', link: { type: 'url', target: `https://example.com/${'a'.repeat(9000)}` } })).toMatch(/web address/);
    const far = { type: 'url', target: `https://example.com/${'a'.repeat(8000)}` };
    expect(spanOf({ text: 'x'.repeat(999_000), link: far })).toMatch(/too long/);
    expect(draftRichTextProblem({ runs: [[{ type: 'ul', items: [[{ text: 'x' }]], depth: 8 }]], kept: [] })).toMatch(/could not be read/);
    // An empty item would leave the items inside it a level up.
    expect(one('- \\|\n  - child')).toMatch(/list item has no words/);
    // An item whose only word is a non-breaking space has words, as an entry's text keeps them.
    expect(draftRichTextProblem({ runs: [[{ type: 'ul', items: [[{ text: '\u00a0', code: true }]] }]], kept: [] })).toBeNull();
    // A link's address only, whatever else its title says: Portable Text's link holds no new tab, rel or count.
    expect(draftTextOf('[Docs](https://example.com "count")')).toEqual([
      { type: 'p', spans: [{ text: 'Docs', link: { type: 'url', target: 'https://example.com' } }] }
    ]);
    expect(
      draftRichTextProblem({
        runs: [[{ type: 'p', spans: [{ text: 'x', link: { type: 'url', target: 'https://example.com', newTab: true } }] }]],
        kept: []
      })
    ).toMatch(/web address/);
    expect(draftTextOf('[x](https://example.com "new tab")')).toEqual([
      { type: 'p', spans: [{ text: 'x', link: { type: 'url', target: 'https://example.com' } }] }
    ]);
  });
});
