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
import { check } from './helpers/properties';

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

  it('reads a payload the same as its text', () => {
    check(
      fc.property(designerNodes, (nodes) => {
        expect(readWebflow(JSON.stringify(payload(nodes)))).toEqual(readWebflow(payload(nodes)));
      })
    );
  });

  it('refuses a payload whose elements don’t fit together: an ID twice, a child that isn’t there, or a loop', () => {
    check(
      fc.property(
        designerNodes.filter((n) => n.length > 1),
        fc.nat(),
        fc.constantFrom('twice', 'missing', 'loop'),
        (nodes, at, damage) => {
          const copy = structuredClone(nodes);
          const parents = copy.filter((n) => n.children?.length);
          if (damage === 'twice') copy[1 + (at % (copy.length - 1))]!._id = copy[0]!._id;
          else if (damage === 'missing' || !parents.length)
            (parents[0] ?? copy.find((n) => !n.text) ?? copy[0]!).children = ['no-such-node'];
          else {
            // The first element with a child is made a child of that child's own subtree, its last element.
            const top = parents[0]!;
            const below = (id: string): RawNode[] => {
              const n = copy.find((x) => x._id === id)!;
              return [n, ...(n.children ?? []).flatMap(below)];
            };
            const inner = below(top.children![0]!).filter((n) => !n.text);
            const holder = inner.at(-1) ?? copy.find((n) => n._id === top.children![0])!;
            if (holder.text) holder.text = undefined;
            holder.children = [...(holder.children ?? []), top._id];
          }
          expect(readWebflow(payload(copy)).ok).toBe(false);
        }
      )
    );
  });

  it('refuses elements nested deeper than its limit', () => {
    check(
      fc.property(fc.integer({ min: 1, max: 20 }), (extra) => {
        const depth = WEBFLOW_LIMITS.depth + extra;
        const nodes = Array.from({ length: depth }, (_, i) => ({
          _id: `d${i}`,
          type: 'Block',
          tag: 'div',
          classes: [],
          children: i + 1 < depth ? [`d${i + 1}`] : [],
          data: {}
        }));
        expect(readWebflow(payload(nodes)).ok).toBe(false);
      }),
      10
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

  it('keeps every word in order, a link it can’t keep keeping its words', () => {
    check(
      fc.property(ptDoc, (doc) => {
        const read: LinkRead = { dropped: 0 };
        expect(richTextToPlain(portableText(doc, read))).toBe(words(doc).join('\n\n'));
        expect(read.dropped).toBeLessThanOrEqual(doc.flatMap((b) => b.markDefs).length);
      })
    );
  });

  it('writes back text read and left as it was, reading the same again', () => {
    check(
      fc.property(ptDoc, (doc) => {
        const read = readPortableText(doc);
        if (!read) return;
        let n = 0;
        const written = writePortableText(doc, read, () => `k${++n}`);
        expect(written).not.toBeNull();
        expect(readPortableText(written)).toEqual(read);
      })
    );
  });

  it('writes text into any value or refuses it, never throwing anything else', () => {
    check(
      fc.property(anyJson, ptDoc, (orig, doc) => {
        const read = readPortableText(doc);
        if (!read) return;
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
