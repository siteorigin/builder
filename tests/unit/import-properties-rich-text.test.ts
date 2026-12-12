/**
 * Properties of the readers of rich text from elsewhere (#5558), checked by fast-check at a fixed seed: a section pasted
 * from Webflow's Designer, Sanity's Portable Text (read for a sync, and edited and written back), and Notion's blocks
 * and property values. Whatever they are given, none throws; each refuses a damaged Webflow payload with a reason; and
 * the words of what they read come through in order, a link that can't be kept keeping its words.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { readWebflow, WEBFLOW_LIMITS, WEBFLOW_TYPE } from '@engine/webflow-paste';
import { richTextToPlain } from '@shared/richtext';
import { notionBlocks, portableText, type LinkRead } from '../../src/main/sources/richtext';
import { notionValue } from '../../src/main/sources/notion';
import { readPortableText, TextRefused, writePortableText } from '../../src/main/sources/portable-text';
import { pickledValue } from '../../src/main/webflow-clipboard';
import { check, wellFormed } from './helpers/properties';

/** Any value a source's JSON may hold, with the shapes these readers look for mixed in. */
const anyJson = fc.oneof(
  fc.jsonValue({ maxDepth: 4 }),
  fc.array(
    fc.record(
      {
        _type: fc.constantFrom('block', 'span', 'image', 'code', 'link', 'reference', 7),
        _key: fc.oneof(fc.string({ maxLength: 4 }), fc.integer()),
        type: fc.constantFrom(
          'paragraph',
          'heading_1',
          'bulleted_list_item',
          'image',
          'title',
          'rich_text',
          'formula',
          'rollup',
          'text',
          'nope'
        ),
        children: fc.jsonValue({ maxDepth: 3 }),
        markDefs: fc.jsonValue({ maxDepth: 2 }),
        marks: fc.jsonValue({ maxDepth: 1 }),
        text: fc.jsonValue({ maxDepth: 1 }),
        style: fc.constantFrom('normal', 'h1', 'h6', 'blockquote', 'x'),
        listItem: fc.constantFrom('bullet', 'number', 'x'),
        level: fc.jsonValue({ maxDepth: 0 }),
        paragraph: fc.jsonValue({ maxDepth: 3 }),
        rich_text: fc.jsonValue({ maxDepth: 3 }),
        title: fc.jsonValue({ maxDepth: 3 })
      },
      { requiredKeys: [] }
    ),
    { maxLength: 6 }
  )
);

/** A paragraph's runs of words: no run empty, words only, so what a reader tidies (spaces, empty runs) never shows. */
const runs = fc.array(fc.stringMatching(/^[A-Za-z0-9]{1,8}( [A-Za-z0-9]{1,8}){0,2}$/), { minLength: 1, maxLength: 4 });
/** A link's address: one a page may keep, or one it may not. */
const href = fc.option(
  fc.constantFrom('https://example.com/a', 'mailto:a@example.com', '/local', 'javascript:alert(1)', 'data:text/html,x', 'notion://x', ''),
  { nil: undefined }
);

// ---------------------------------------------------------------------------
// Webflow
// ---------------------------------------------------------------------------

type RawNode = Record<string, unknown> & { _id: string; children?: string[] };

const ELEMENTS = [
  'Section',
  'Container',
  'Block',
  'Heading',
  'Paragraph',
  'List',
  'ListItem',
  'Link',
  'Image',
  'Grid',
  'FormWrapper',
  'HtmlEmbed',
  'Unknown'
];

/** A Designer payload of a tree of elements, words at its leaves, as Designer copies one. */
const designerNodes: fc.Arbitrary<RawNode[]> = fc
  .array(fc.tuple(fc.nat(), fc.constantFrom(...ELEMENTS), fc.stringMatching(/^[A-Za-z ]{1,20}$/)), { minLength: 1, maxLength: 20 })
  .map((spec) => {
    const nodes: RawNode[] = [];
    spec.forEach(([parent, type, words], i) => {
      const id = `n${i}`;
      // Every other node a text under the one before it; the rest elements, under an element made earlier or at the top.
      const elements = nodes.filter((n) => !n.text);
      if (i % 2 === 1 && elements.length) {
        nodes.push({ _id: id, text: true, v: words });
        elements[elements.length - 1]!.children!.push(id);
        return;
      }
      nodes.push({
        _id: id,
        type,
        tag: type === 'Heading' ? 'h2' : type === 'Paragraph' ? 'p' : 'div',
        classes: [],
        children: [],
        data: {}
      });
      if (elements.length && parent % 3 !== 0) elements[parent % elements.length]!.children!.push(id);
    });
    return nodes;
  });

const payload = (nodes: unknown[]) => ({
  type: WEBFLOW_TYPE,
  payload: { nodes, styles: [], assets: [], ix1: [], ix2: { interactions: [] } },
  meta: {}
});

/**
 * A section Designer copies that the reader brings in: headings and paragraphs of words in a Section, and the words in
 * the order they come. A second section may stand beside it.
 */
const readableSection = fc
  .array(fc.tuple(fc.constantFrom('Heading', 'Paragraph'), fc.stringMatching(/^[A-Za-z]{1,12}( [A-Za-z]{1,12}){0,3}$/)), {
    minLength: 1,
    maxLength: 6
  })
  .map((kids) => {
    const nodes: RawNode[] = [{ _id: 'root', type: 'Section', tag: 'section', classes: [], children: [], data: {} }];
    kids.forEach(([type, words], i) => {
      nodes[0]!.children!.push(`k${i}`);
      nodes.push({ _id: `k${i}`, type, tag: type === 'Heading' ? 'h2' : 'p', classes: [], children: [`t${i}`], data: {} });
      nodes.push({ _id: `t${i}`, text: true, v: words });
    });
    return { nodes, words: kids.map(([, w]) => w) };
  });

/** Every text a reading's blocks hold, in order. */
const blockWords = (blocks: unknown): string[] =>
  Array.isArray(blocks)
    ? blocks.flatMap(blockWords)
    : blocks && typeof blocks === 'object'
      ? [
          ...(typeof (blocks as { text?: unknown }).text === 'string' ? [(blocks as { text: string }).text] : []),
          ...blockWords((blocks as { children?: unknown }).children)
        ]
      : [];

describe('a section pasted from Webflow', () => {
  it('reads any value or text without throwing, refusing what is no payload with a reason', () => {
    check(
      fc.property(fc.oneof(anyJson, fc.string({ maxLength: 200 }), designerNodes.map(payload)), (input) => {
        const r = readWebflow(input);
        if (!r.ok) expect(r.error).toBeTruthy();
      }),
      200
    );
  });

  it('brings in the headings and paragraphs of a section, their words in order, from its object or its text', () => {
    check(
      fc.property(readableSection, ({ nodes, words }) => {
        const r = readWebflow(payload(nodes));
        if (!r.ok) throw new Error(r.error);
        expect(blockWords(r.blocks)).toEqual(words);
        expect(readWebflow(JSON.stringify(payload(nodes)))).toEqual(r);
      })
    );
  });

  it('reads a payload the same as its text', () => {
    check(
      fc.property(designerNodes, (nodes) => {
        expect(readWebflow(JSON.stringify(payload(nodes)))).toEqual(readWebflow(payload(nodes)));
      })
    );
  });

  it('refuses a section it would bring in once its elements don’t fit together: an ID twice, a child that isn’t there, or a loop', () => {
    check(
      fc.property(readableSection, readableSection, fc.nat(), fc.constantFrom('twice', 'missing', 'loop'), (one, other, at, damage) => {
        // A good section beside the damaged one, renamed so the two share no ID.
        const beside = other.nodes.map((n) => ({
          ...n,
          _id: `b-${n._id}`,
          ...(n.children ? { children: n.children.map((c) => `b-${c}`) } : {})
        }));
        const nodes = [...structuredClone(one.nodes), ...beside];
        expect(readWebflow(payload(nodes)).ok, 'the payload before it is damaged').toBe(true);
        const kid = nodes[1 + 2 * (at % ((one.nodes.length - 1) / 2))]!;
        if (damage === 'twice') kid._id = 'root';
        else if (damage === 'missing') kid.children = ['no-such-node'];
        // The section made a child of its own heading or paragraph.
        else kid.children = [...kid.children!, 'root'];
        const r = readWebflow(payload(nodes));
        expect(r.ok, damage).toBe(false);
        if (!r.ok) expect(r.error).toMatch(/damaged/);
      })
    );
  });

  it('takes elements nested as deep as its limit, and refuses one level deeper', () => {
    const chain = (depth: number) => [
      ...Array.from({ length: depth - 1 }, (_, i) => ({
        _id: `d${i}`,
        type: 'Block',
        tag: 'div',
        classes: [],
        children: [`d${i + 1}`],
        data: {}
      })),
      { _id: `d${depth - 1}`, type: 'Paragraph', tag: 'p', classes: [], children: ['words'], data: {} },
      { _id: 'words', text: true, v: 'Deep down' }
    ];
    check(
      fc.property(fc.integer({ min: 1, max: 20 }), (extra) => {
        expect(readWebflow(payload(chain(WEBFLOW_LIMITS.depth - extra))).ok).toBe(true);
        expect(readWebflow(payload(chain(WEBFLOW_LIMITS.depth + extra))).ok).toBe(false);
      }),
      10
    );
  });
});

/** Web custom data as Chromium writes it: the payload's size, how many types, then each type and its value in UTF-16. */
function pickle(entries: Array<[string, string]>): Uint8Array {
  const parts: number[] = [];
  const u32 = (n: number) => parts.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
  const str = (s: string) => {
    u32(s.length);
    for (let i = 0; i < s.length; i++) parts.push(s.charCodeAt(i) & 255, s.charCodeAt(i) >>> 8);
    while (parts.length % 4) parts.push(0);
  };
  u32(0);
  u32(entries.length);
  for (const [type, value] of entries) {
    str(type);
    str(value);
  }
  const bytes = new Uint8Array(parts);
  new DataView(bytes.buffer).setUint32(0, bytes.length - 4, true);
  return bytes;
}

describe('Webflow’s paste on the clipboard, in Chromium’s web custom data', () => {
  const entries = fc
    // A value never starts with a byte order mark, which the UTF-16 decoder takes as one rather than as text.
    .uniqueArray(
      fc.tuple(
        fc.stringMatching(/^[a-z]{1,8}\/[a-z.+-]{1,12}$/),
        wellFormed({ maxLength: 300 }).filter((v) => !v.startsWith('\ufeff'))
      ),
      {
        minLength: 3,
        maxLength: 6,
        selector: ([t]) => t
      }
    )
    .chain((list) => fc.tuple(fc.constant(list), fc.nat({ max: list.length - 1 })));

  it('finds a type’s value wherever it is among the others', () => {
    check(
      fc.property(entries, ([list, i]) => {
        const [type, value] = list[i]!;
        // The head is the first 200 UTF-16 units: one that ends on the first half of a character ends in a stand-in.
        const head = value.slice(0, 200).replace(/[\ud800-\udbff]$/, '\ufffd');
        expect(pickledValue(pickle(list), type)).toEqual({ length: value.length, head, text: value });
        expect(pickledValue(pickle(list), 'no/such-type')).toBeNull();
      })
    );
  });

  it('reads a value whose 200th unit is the first half of a character, and one longer than its head', () => {
    const value = `${'a'.repeat(199)}😀${'b'.repeat(10)}`;
    expect(pickledValue(pickle([['application/json', value]]), 'application/json')).toEqual({
      length: value.length,
      head: `${'a'.repeat(199)}\ufffd`,
      text: value
    });
  });

  it('never claims a whole value from bytes cut short, wherever they are cut', () => {
    check(
      fc.property(entries, fc.nat(), ([list, i], cut) => {
        const [type, value] = list[i]!;
        const bytes = pickle(list);
        const got = pickledValue(bytes.subarray(0, cut % (bytes.length + 1)), type);
        if (got === null) return;
        expect(got.length).toBe(value.length);
        // Cut inside a character of two halves, the head ends in a stand-in for it: only ever sniffed and stamped.
        expect(value.startsWith(got.head.replace(/\ufffd$/, ''))).toBe(true);
        if (got.text !== null) expect(got.text).toBe(value);
      })
    );
  });

  it('reads any bytes without throwing', () => {
    check(
      fc.property(fc.uint8Array({ maxLength: 200 }), fc.string({ maxLength: 12 }), (bytes, type) => {
        pickledValue(bytes, type);
      }),
      200
    );
  });
});

// ---------------------------------------------------------------------------
// Portable Text
// ---------------------------------------------------------------------------

/** Paragraphs of Portable Text, each run of words marked by a link of its own or none. */
const ptDoc = fc
  .array(fc.array(fc.tuple(fc.stringMatching(/^[A-Za-z0-9]{1,8}$/), href), { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 4 })
  .map((paras) =>
    paras.map((spans, p) => ({
      _type: 'block',
      _key: `b${p}`,
      style: 'normal',
      markDefs: spans.flatMap(([, h], s) => (h === undefined ? [] : [{ _type: 'link', _key: `l${p}-${s}`, href: h }])),
      children: spans.map(([text, h], s) => ({
        _type: 'span',
        _key: `s${p}-${s}`,
        text: `${text} `,
        marks: h === undefined ? [] : [`l${p}-${s}`]
      }))
    }))
  );

const words = (doc: Array<{ children: Array<{ text: string }> }>) =>
  doc.map((b) =>
    b.children
      .map((c) => c.text)
      .join('')
      .trim()
  );

describe('Portable Text', () => {
  it('reads any value as text without throwing', () => {
    check(
      fc.property(anyJson, (v) => {
        portableText(v);
        readPortableText(v);
      }),
      200
    );
  });

  // #5580: a list item's level that can't be made a number crashes the reader. The JSON values above never make one.
  it.fails('reads a list item whose level is an object with no way to be a number (#5580)', () => {
    const doc = [{ _type: 'block', listItem: 'bullet', level: { toString: null }, children: [{ _type: 'span', text: 'Example' }] }];
    expect(richTextToPlain(portableText(doc))).toBe('Example');
  });

  it('keeps every word in order, a link it can’t keep keeping its words', () => {
    check(
      fc.property(ptDoc, (doc) => {
        const read: LinkRead = { dropped: 0 };
        expect(richTextToPlain(portableText(doc, read))).toBe(words(doc).join('\n\n'));
        expect(read.dropped).toBeLessThanOrEqual(doc.flatMap((b) => b.markDefs).length);
      })
    );
  });

  it('reads every document it is given as text to edit, its words in order', () => {
    check(
      fc.property(ptDoc, (doc) => {
        const read = readPortableText(doc);
        expect(read, 'the draft of a document of paragraphs').not.toBeNull();
        expect(read!.kept).toEqual([]);
        expect(richTextToPlain(read!.runs.flat())).toBe(words(doc).join('\n\n'));
      })
    );
  });

  it('writes back text left as it was, reading the same again, and an edit as the author made it', () => {
    check(
      fc.property(ptDoc, fc.stringMatching(/^[A-Za-z]{1,12}$/), (doc, added) => {
        const read = readPortableText(doc)!;
        let n = 0;
        const same = writePortableText(doc, read, () => `k${++n}`);
        expect(readPortableText(same)).toEqual(read);
        // A paragraph added at the end: the rest as it was, and the new one's words after them.
        const edited = { ...read, runs: [[...read.runs[0]!, { type: 'p' as const, spans: [{ text: added }] }], ...read.runs.slice(1)] };
        const written = writePortableText(doc, edited, () => `k${++n}`);
        expect(written).not.toBeNull();
        expect(written).not.toEqual(doc);
        expect(richTextToPlain(readPortableText(written)!.runs.flat())).toBe([...words(doc), added].join('\n\n'));
        // The document it was written from is left as it was.
        expect(readPortableText(doc)).toEqual(read);
      })
    );
  });

  it('writes text into any value or refuses it, never throwing anything else', () => {
    check(
      fc.property(anyJson, ptDoc, (orig, doc) => {
        const read = readPortableText(doc)!;
        let n = 0;
        try {
          writePortableText(orig, read, () => `k${++n}`);
        } catch (e) {
          if (!(e instanceof TextRefused)) throw e;
        }
      }),
      100
    );
  });
});

// ---------------------------------------------------------------------------
// Notion
// ---------------------------------------------------------------------------

const notionRun = (content: string, link?: string) => ({
  type: 'text',
  text: { content, link: link === undefined ? null : { url: link } },
  annotations: { bold: false, italic: false, strikethrough: false, underline: false, code: false, color: 'default' },
  plain_text: content,
  href: link ?? null
});

const notionParas = fc.array(
  fc.array(
    fc.tuple(
      runs.map((r) => r.join(' ')),
      href
    ),
    { minLength: 1, maxLength: 3 }
  ),
  { minLength: 1, maxLength: 4 }
);

describe('Notion', () => {
  it('reads any value as blocks or a property’s value without throwing', () => {
    check(
      fc.property(anyJson, fc.integer({ min: 0, max: 6 }), (v, depth) => {
        notionBlocks(v);
        notionValue(v, depth);
        if (Array.isArray(v)) for (const x of v) notionValue(x);
      }),
      200
    );
  });

  it('keeps every word of its blocks in order, a link it can’t keep keeping its words', () => {
    check(
      fc.property(notionParas, (paras) => {
        const blocks = paras.map((rs, i) => ({
          object: 'block',
          id: `p${i}`,
          type: 'paragraph',
          has_children: false,
          in_trash: false,
          paragraph: { rich_text: rs.map(([t, h], k) => notionRun(k ? ` ${t}` : t, h)), color: 'default' }
        }));
        const read: LinkRead = { dropped: 0 };
        expect(richTextToPlain(notionBlocks(blocks, read))).toBe(paras.map((rs) => rs.map(([t]) => t).join(' ')).join('\n\n'));
      })
    );
  });

  it('reads a title or text property as its runs’ words, in order', () => {
    check(
      fc.property(fc.constantFrom('title', 'rich_text'), fc.array(fc.string({ maxLength: 12 }), { maxLength: 5 }), (type, parts) => {
        expect(notionValue({ type, [type]: parts.map((p) => notionRun(p)) })).toBe(parts.join(''));
      })
    );
  });
});
