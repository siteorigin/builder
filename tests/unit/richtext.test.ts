import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import type { Component } from 'svelte';
import type { ComponentDefinition, InstanceNode, LinkValue, ProjectState, RichText } from '@shared/types';
import {
  cleanBlocks,
  cleanSpans,
  linkFromTarget,
  mergeLists,
  parseRichText,
  richTextToMarkdown,
  richTextToParagraphs,
  richTextToPlain,
  toRichText,
  withoutArticleForms
} from '@shared/richtext';
import { createStarterState } from '@catalogue/starters';
import { catalogueComponent } from '@catalogue/index';
import { applyOperations, pageLinkReferences } from '@pipeline/apply';
import { installComponent, makeInstance } from '@engine/install';
import { validateState } from '@pipeline/validate';
import { pageIds } from '@generator/checks';
import { normalizeRichText } from '@engine/values';
import { fieldValue } from '../../src/main/sources/mapping';
import { P } from '@catalogue/dsl';
import { foundationDesign, type DesignSpec } from './fixtures/packs';
import { RUNTIME_DIR, generateManagedComponent, generateProject, resolveRichText } from '@generator/index';
import { IMAGE_SVELTE, LINK_SVELTE, RICHTEXT_SVELTE, UTIL_JS } from '@generator/runtime-files';
import { blocksFromDom, type RichDomNode } from '../../src/renderer/src/lib/richtext';
import { relsFromAttribute } from '@shared/link-rel';

const fresh = () => createStarterState('business', 'Test Studio', false);
const home = (s: ProjectState) => s.pages[s.site.homePageId];
const pageNamed = (s: ProjectState, title: string) => Object.values(s.pages).find((p) => p.title === title)!;
const place = (s: ProjectState, componentId: string, props: Record<string, unknown> = {}) => {
  const node = makeInstance(s.components[installComponent(s, componentId)], props);
  home(s).nodes[node.id] = node;
  home(s).rootIds.push(node.id);
  return node;
};
/** A text section and a pricing table built in the editor: rich text shown from a property, and from a list's field. */
const TEXT: DesignSpec = {
  componentId: 'content.text',
  name: 'Text',
  properties: { body: P.rich('Text', ['Default paragraph']) },
  parts: { root: { nodeId: 'root', label: 'Text' }, body: { nodeId: 'body', label: 'Text' } },
  build: (b) => b.el('root', 'section', { name: 'Text' }, [b.rich('body', { $prop: 'body' }, { name: 'Text' })])
};
const PRICING: DesignSpec = {
  componentId: 'pricing.plans',
  name: 'Pricing',
  properties: {
    plans: P.list('Plans', 'Plan', { name: P.str('Name', 'Plan'), features: P.rich('Features', ['A feature'], { plainAs: 'check' }) }, [
      { name: 'Consultation', features: ['Two hours in your home'] }
    ])
  },
  parts: { root: { nodeId: 'root', label: 'Pricing' } },
  build: (b) =>
    b.el('root', 'section', { name: 'Pricing' }, [
      b.el('grid', 'ul', { name: 'Plans' }, [
        b.repeat('cards', 'plans', [
          b.el('plan', 'li', { name: 'Plan' }, [
            b.text('name', 'h3', { $item: 'name' }, { name: 'Name' }),
            b.rich('features', { $item: 'features' }, { name: 'Features' })
          ])
        ])
      ])
    ])
};
/**
 * Foundation's section as a project holds it from when the theme's sections were built in the editor: the design under
 * the theme's ID, installed with its lock entry. The release's own is a code component, with no tree to bind rich text.
 */
const managedAs = (s: ProjectState, spec: DesignSpec): ComponentDefinition => {
  const id = installComponent(s, spec.componentId);
  // A copy: the design's properties are the spec's own objects, which a test changes.
  s.components[id] = structuredClone(foundationDesign(spec));
  return s.components[id];
};

const p = (...spans: Array<string | Record<string, unknown>>) => ({
  type: 'p',
  spans: spans.map((x) => (typeof x === 'string' ? { text: x } : x))
});

describe('canonical single spans', () => {
  it('keeps the text and marks, removes unused fields and returns an independent span', () => {
    const link: LinkValue = { type: 'url', target: 'https://example.com' };
    const source = Object.freeze({ text: 'The first 10\u00a0kg', strong: true, em: false, code: true, link, other: true });
    const [value] = cleanSpans([source]);
    expect(value).toEqual({ text: source.text, strong: true, code: true, link });
    value.text = 'Changed';
    expect(source.text).toBe('The first 10\u00a0kg');
  });
  it('collapses spaces that only become neighbours after runs join', () => {
    expect(cleanSpans([{ text: 'one ' }, { text: ' two' }, { text: '\n three ' }])).toEqual([{ text: 'one two\nthree' }]);
    expect(cleanSpans([{ text: 'one ' }, { text: ' two ', strong: true }, { text: ' three' }])).toEqual([
      { text: 'one ' },
      { text: 'two', strong: true },
      { text: ' three' }
    ]);
    expect(cleanSpans([{ text: 'a\nb', code: true }, { text: '\u00a0c' }])).toEqual([{ text: 'a b', code: true }, { text: '\u00a0c' }]);
  });

  it('still cleans empty, marked, broken and anchored runs', () => {
    expect(cleanSpans([{ text: '' }])).toEqual([]);
    expect(cleanSpans([{ text: '  \n ' }])).toEqual([]);
    expect(cleanSpans([{ text: '  once   twice\tthree\fmore ', strong: true }])).toEqual([{ text: 'once twice three more', strong: true }]);
    expect(cleanSpans([{ text: 'one\rtwo\r\nthree' }])).toEqual([{ text: 'one two\nthree' }]);
    expect(cleanSpans([{ text: 'x\ny', code: true }])).toEqual([{ text: 'x y', code: true }]);
    expect(cleanSpans([{ text: 'word', id: 'bad id' }])).toEqual([{ text: 'word' }]);
    expect(cleanSpans([{ text: 'word', id: 'here' }])).toEqual([{ text: 'word', id: 'here' }]);
  });
});

describe('rich text input', () => {
  const s = fresh();
  const about = pageNamed(s, 'About');
  const norm = (v: unknown, plainAs?: 'ul' | 'ol' | 'check') => normalizeRichText(v, s, 'Body', plainAs);

  it('reads a plain string as one paragraph per line', () => {
    expect(norm('One\n\nTwo\nThree')).toEqual([p('One'), p('Two'), p('Three')]);
    expect(norm('')).toEqual([]);
    expect(norm(['One', '  ', 'Two'])).toEqual([p('One'), p('Two')]);
  });

  it('keeps accepting the old ** and * markers', () => {
    expect(norm('A **bold** and *italic* word')).toEqual([
      p('A ', { text: 'bold', strong: true }, ' and ', { text: 'italic', em: true }, ' word')
    ]);
    expect(norm(['**One**', '*Two*'])).toEqual([p({ text: 'One', strong: true }), p({ text: 'Two', em: true })]);
    expect(norm('***both***')).toEqual([p({ text: 'both', strong: true, em: true })]);
    expect(norm('**bold *both* bold**')).toEqual([
      p({ text: 'bold', strong: true }, ' ', { text: 'both', strong: true, em: true }, ' ', { text: 'bold', strong: true })
    ]);
  });

  it('leaves asterisks that are not marks alone', () => {
    expect(norm('2 * 3 * 4')).toEqual([p('2 * 3 * 4')]);
    expect(norm('5* hotel')).toEqual([p('5* hotel')]);
    expect(norm('an \\*escaped\\* word')).toEqual([p('an *escaped* word')]);
  });

  it('reads block markers', () => {
    expect(norm('### Title\n#### Sub\n> Quote\n- A\n- B\n1. One\n- [x] Done')).toEqual([
      { type: 'h3', spans: [{ text: 'Title' }] },
      { type: 'h4', spans: [{ text: 'Sub' }] },
      { type: 'blockquote', spans: [{ text: 'Quote' }] },
      { type: 'ul', items: [[{ text: 'A' }], [{ text: 'B' }]] },
      { type: 'ol', items: [[{ text: 'One' }]] },
      { type: 'check', items: [[{ text: 'Done' }]] }
    ]);
  });

  it('stores a page ID for a link written as a route', () => {
    expect(norm(`See [our story](${about.route}) and [the team](${about.route}#team).`)).toEqual([
      p(
        'See ',
        { text: 'our story', link: { type: 'page', target: about.id } },
        ' and ',
        { text: 'the team', link: { type: 'page', target: about.id, anchor: 'team' } },
        '.'
      )
    ]);
    expect(norm(`[x](${about.id})`)).toEqual([p({ text: 'x', link: { type: 'page', target: about.id } })]);
    expect(norm('[web](https://example.com/a "new tab")')).toEqual([
      p({ text: 'web', link: { type: 'url', target: 'https://example.com/a', newTab: true } })
    ]);
    expect(norm('[mail](mailto:hi@example.com)')).toEqual([p({ text: 'mail', link: { type: 'email', target: 'hi@example.com' } })]);
  });

  it('refuses a route with no page, and leaves anything else in brackets as text', () => {
    expect(() => norm('[x](/no-such-page/)')).toThrow(/no page or entry has the route/);
    expect(norm('[x](javascript:alert(1))')[0]).toEqual(p('[x](javascript:alert(1))'));
    expect(norm('[1](see note)')).toEqual([p('[1](see note)')]);
  });

  it('validates structured blocks and every link in them', () => {
    expect(norm([{ type: 'p', spans: [{ text: 'a', strong: true, junk: 1 }] }])).toEqual([p({ text: 'a', strong: true })]);
    expect(norm([{ type: 'ul', items: [[{ text: 'a' }], [{ text: 'b', link: { type: 'page', target: about.id } }]] }])).toEqual([
      { type: 'ul', items: [[{ text: 'a' }], [{ text: 'b', link: { type: 'page', target: about.id } }]] }
    ]);
    expect(() => norm([{ type: 'p', spans: [{ text: 'a', link: { type: 'page', target: 'pg_nope' } }] }])).toThrow(/does not exist/);
    expect(() => norm([{ type: 'p', spans: [{ text: 'a', link: { type: 'url', target: 'javascript:alert(1)' } }] }])).toThrow(/http/);
    expect(() => norm([{ type: 'marquee', spans: [] }])).toThrow(/expected text or blocks/);
    expect(() => norm([{ type: 'p', spans: [{ nope: 1 }] }])).toThrow(/span/);
    expect(() => norm({ type: 'p' })).toThrow(/expected text/);
  });

  it('drops a link of type none, and limits size', () => {
    expect(norm([{ type: 'p', spans: [{ text: 'a', link: { type: 'none', target: '' } }] }])).toEqual([p('a')]);
    expect(() => norm('x'.repeat(20001))).toThrow(/too long/);
    expect(() => norm(Array.from({ length: 501 }, (_, i) => `p${i}`))).toThrow(/too long/);
  });

  it('makes plain lines items of a property that shows a list', () => {
    expect(norm(['One', 'Two'], 'check')).toEqual([{ type: 'check', items: [[{ text: 'One' }], [{ text: 'Two' }]] }]);
    expect(norm('One\nTwo', 'ul')).toEqual([{ type: 'ul', items: [[{ text: 'One' }], [{ text: 'Two' }]] }]);
  });

  it('is unchanged by a second pass', () => {
    const once = norm(`### T\nA **b** *c* [d](${about.route})\n- e\n- [x] f`);
    expect(norm(once)).toEqual(once);
  });

  it('reads back its own text form exactly', () => {
    const value = norm([
      { type: 'h3', spans: [{ text: 'Title * with star' }] },
      {
        type: 'p',
        spans: [
          { text: '- not a list, 2 * 3 [x] ' },
          { text: 'bold', strong: true },
          { text: ' ' },
          { text: 'both', strong: true, em: true },
          { text: ' ' },
          { text: 'link', link: { type: 'page', target: about.id, anchor: 'team' } }
        ]
      },
      { type: 'p', spans: [{ text: '1. not a list either' }] },
      { type: 'p', spans: [{ text: '### not a heading' }] },
      { type: 'p', spans: [{ text: '> not a quote' }] },
      { type: 'blockquote', spans: [{ text: 'Quote' }] },
      { type: 'ul', items: [[{ text: 'A' }], [{ text: 'web', link: { type: 'url', target: 'https://example.com/', newTab: true } }]] },
      { type: 'ol', items: [[{ text: 'One' }], [{ text: 'Two' }]] },
      { type: 'check', items: [[{ text: 'Done' }]] }
    ]);
    expect(norm(richTextToMarkdown(value, s.pages))).toEqual(value);
  });

  describe('reads back its own text form for each case that needs care', () => {
    const team = { type: 'page', target: about.id, anchor: 'team' };
    const cases: Array<[string, RichText, ('ul' | 'ol' | 'check')?]> = [
      [
        'marks that touch',
        [
          p({ text: 'a', strong: true }, { text: 'b', em: true }, { text: 'c', strong: true, em: true }, { text: 'd', strong: true }, 'e', {
            text: 'f',
            em: true
          })
        ] as unknown as RichText
      ],
      [
        'a mark touching a link',
        [p({ text: 'a', strong: true }, { text: 'b', link: team }, { text: 'c', em: true })] as unknown as RichText
      ],
      ['lines that start like numbered items', [p('1) not a list'), p('2. nor this'), p('3)also not')] as unknown as RichText],
      [
        'URLs with parentheses',
        [
          p({ text: 'wiki', link: { type: 'url', target: 'https://en.wikipedia.org/wiki/Foo_(bar)' } }, ' ', {
            text: 'odd',
            link: { type: 'url', target: 'https://example.com/a)b(' }
          })
        ] as unknown as RichText
      ],
      [
        'paragraphs in a field whose plain lines are items',
        [p('Intro'), { type: 'check', items: [[{ text: 'One' }], [{ text: '- two' }]] }, p('- dash'), p('Outro')] as unknown as RichText,
        'check'
      ],
      ['a page link with an anchor', [p({ text: 'the team', link: team })] as unknown as RichText]
    ];
    for (const [name, value, plainAs] of cases)
      it(name, () => {
        // Each fixture is already canonical, so the round trip is compared with exactly what was written.
        expect(norm(value, plainAs)).toEqual(value);
        expect(norm(richTextToMarkdown(value, s.pages, plainAs), plainAs)).toEqual(value);
      });

    it('reads each case as written by hand, too', () => {
      expect(norm('1) One\n2) Two')).toEqual([{ type: 'ol', items: [[{ text: 'One' }], [{ text: 'Two' }]] }]);
      expect(norm('[wiki](https://en.wikipedia.org/wiki/Foo_(bar))')).toEqual([
        p({ text: 'wiki', link: { type: 'url', target: 'https://en.wikipedia.org/wiki/Foo_(bar)' } })
      ]);
      expect(norm('[**a** b](https://example.com/)')).toEqual([
        p(
          { text: 'a', strong: true, link: { type: 'url', target: 'https://example.com/' } },
          { text: ' b', link: { type: 'url', target: 'https://example.com/' } }
        )
      ]);
      expect(norm('One\n\\|Two', 'check')).toEqual([{ type: 'check', items: [[{ text: 'One' }]] }, p('Two')]);
    });

    it('writes a grouped link in parts where one label would not read back (#6438)', () => {
      const link = { type: 'url', target: 'https://example.com/' } as const;
      // Code holding a bracket loses its own link, as it did alone, and never the words' beside it.
      const code = p({ text: 'Use ', link }, { text: 'arr[0]', code: true, link }, { text: ' here', link });
      const written = richTextToMarkdown([code] as unknown as RichText, s.pages);
      expect(written.startsWith('[Use ](https://example.com/)')).toBe(true);
      expect(written.endsWith('[ here](https://example.com/)')).toBe(true);
    });

    it('reads a page ID with an anchor as that page', () => {
      expect(norm(`[the team](${about.id}#team)`)).toEqual([p({ text: 'the team', link: team })]);
      expect(norm(`[x](${about.id}#not an anchor)`)).toEqual([p(`[x](${about.id}#not an anchor)`)]);
    });
  });

  it('parses hostile input in linear time', () => {
    const link = (target: string) => ({ type: 'url' as const, target });
    // About 120 000 characters each: linear parsing takes milliseconds, a quadratic scan many seconds.
    const inputs: Array<[string, string]> = [
      ...['*a ', '[', '**a ', '[a]('].map((unit): [string, string] => [unit, unit.repeat(Math.ceil(120_000 / unit.length))]),
      ['a link whose words are many marked runs', `[${'*a* '.repeat(30_000)}](https://example.com/${'x'.repeat(1900)})`],
      ['many lines that go on after a break', 'a\\\n'.repeat(200_000)]
    ];
    for (const [name, input] of inputs) {
      const started = performance.now();
      const out = parseRichText(input, { markdown: true, link });
      expect(performance.now() - started, name).toBeLessThan(1500);
      expect(richTextToPlain(out).length, name).toBeGreaterThan(0);
    }
  });

  it('cleans a marked run of many line breaks in linear time', () => {
    const text = 'A' + '\n'.repeat(400_000) + 'B';
    const started = performance.now();
    const out = cleanBlocks([{ type: 'p', spans: [{ text, strong: true }] }]);
    expect(performance.now() - started).toBeLessThan(1500);
    expect(out).toEqual([p({ text, strong: true })]);
  });

  it('reads a line ending in a backslash as a line break inside the block', () => {
    expect(norm('Harbour Lane Studio\\\n12 Quay Street\\\nPort Town\n\nNext')).toEqual([
      p('Harbour Lane Studio\n12 Quay Street\nPort Town'),
      p('Next')
    ]);
    expect(norm('- One\\\n  more\n- Two')).toEqual([{ type: 'ul', items: [[{ text: 'One\nmore' }], [{ text: 'Two' }]] }]);
    // Only an odd run of backslashes breaks the line: an even run is escaped backslashes.
    expect(norm('C:\\\\\nNext')).toEqual([p('C:\\'), p('Next')]);
    expect(norm('A' + '\\'.repeat(5) + '\nB')).toEqual([p('A' + '\\'.repeat(2) + '\nB')]);
    // A marker is followed by any space but a line break.
    expect(norm('1.\u00a0Buy')).toEqual([{ type: 'ol', items: [[{ text: 'Buy' }]] }]);
    expect(norm('###\u00a0Title\n-\u00a0Item')).toEqual([
      { type: 'h3', spans: [{ text: 'Title' }] },
      { type: 'ul', items: [[{ text: 'Item' }]] }
    ]);
    // A string never goes on into the next one, and old strings are read for their marks only.
    expect(norm(['A\\', 'B'])).toEqual([p('A\n'), p('B')]);
    expect(toRichText(['A\\', 'B'])).toEqual([p('A\\'), p('B')]);
  });

  it('keeps line breaks in structured blocks, without the spaces around them', () => {
    expect(norm([{ type: 'p', spans: [{ text: 'a \r\n b' }, { text: ' bold \n', strong: true }, { text: 'c' }] }])).toEqual([
      p('a\nb ', { text: 'bold', strong: true }, '\nc')
    ]);
    // A carriage return alone is spacing, as it always was.
    expect(
      norm([
        { type: 'p', spans: [{ text: 'a\rb' }] },
        { type: 'p', spans: [{ text: 'c\rd', strong: true }] }
      ])
    ).toEqual([p('a b'), p({ text: 'c d', strong: true })]);
    expect(toRichText(['A\rB'])).toEqual([p('A B')]);
    expect(norm([{ type: 'p', spans: [{ text: '\nlead and trail\n\n' }] }])).toEqual([p('\nlead and trail\n\n')]);
    // A block of breaks alone has nothing to show.
    expect(
      norm([
        { type: 'p', spans: [{ text: ' \n \n' }] },
        { type: 'p', spans: [{ text: 'x' }] }
      ])
    ).toEqual([p('x')]);
    // Every break counts toward the size limit.
    expect(() => norm([{ type: 'p', spans: [{ text: 'a' + '\n'.repeat(20000) }] }])).toThrow(/too long/);
  });

  it('reads back line breaks from its own text form exactly', () => {
    const value = norm([
      { type: 'p', spans: [{ text: 'Harbour Lane Studio\n12 Quay Street' }] },
      { type: 'p', spans: [{ text: 'ends with a backslash \\\nthen more' }] },
      {
        type: 'p',
        spans: [
          { text: 'Before ' },
          { text: 'bold\nlink', strong: true, link: { type: 'page', target: about.id } },
          { text: '\n- not a list' }
        ]
      },
      { type: 'p', spans: [{ text: '\nstarts and ends with a break\n\n' }] },
      { type: 'h3', spans: [{ text: 'Two\nlines' }] },
      { type: 'h3', spans: [{ text: '\nAfter a break' }] },
      { type: 'p', spans: [{ text: 'A\n\u00a0spaced on purpose' }] },
      { type: 'blockquote', spans: [{ text: 'Quote ending in a break\n' }] },
      { type: 'ul', items: [[{ text: 'Item\n### not a heading' }], [{ text: 'Last\n' }]] }
    ]);
    const text = richTextToMarkdown(value, s.pages);
    expect(text).toContain('Harbour Lane Studio\\\n12 Quay Street');
    expect(norm(text)).toEqual(value);
    expect(norm(richTextToMarkdown(value, s.pages, 'ul'), 'ul')).toEqual(value);
  });

  it('gives plain words and old-style paragraphs when that is all a place can hold', () => {
    const value = norm('A **b**\n- c\n- *d*');
    expect(richTextToPlain(value)).toBe('A b\n\nc\nd');
    expect(richTextToParagraphs(value)).toEqual(['A **b**', 'c', '*d*']);
  });

  it('reads an unmigrated value without failing', () => {
    expect(toRichText(['With **bold**'])).toEqual([p('With ', { text: 'bold', strong: true })]);
    expect(toRichText('One\n\nTwo')).toEqual([p('One'), p('Two')]);
    expect(toRichText(null)).toEqual([]);
    expect(toRichText(['A', 'B'], 'check')).toEqual([{ type: 'check', items: [[{ text: 'A' }], [{ text: 'B' }]] }]);
    // Old strings were only ever read for their marks: nothing else in them becomes structure.
    expect(toRichText(['- not a list [x](/y/)'])).toEqual([p('- not a list [x](/y/)')]);
  });
});

describe('links inside rich text are real links', () => {
  const withLink = () => {
    const s = fresh();
    const about = pageNamed(s, 'About');
    const before = pageLinkReferences(s, about.id);
    const node = place(s, 'content.text', { body: normalizeRichText(`Read [about us](${about.route}).`, s, 'Body') });
    return { s, about, node, before };
  };

  it('goes to a heading’s own ID, which the page’s checks count among its sections (#6258)', () => {
    const s = fresh();
    const about = pageNamed(s, 'About');
    const missing = () => validateState(s).filter((d) => d.code === 'LINK_SECTION_MISSING');
    place(s, 'content.text', {
      body: normalizeRichText(
        [{ type: 'p', spans: [{ text: 'Hours', link: { type: 'page', target: about.id, anchor: 'hours' } }] }],
        s,
        'Body'
      )
    });
    expect(missing()).toHaveLength(1);
    expect(pageIds(s, about.id).has('hours')).toBe(false);
    const node = makeInstance(s.components[installComponent(s, 'content.text')], {
      body: normalizeRichText([{ type: 'h3', spans: [{ text: 'Reception times' }], id: 'hours' }], s, 'Body')
    });
    about.nodes[node.id] = node;
    about.rootIds.push(node.id);
    expect(pageIds(s, about.id).has('hours')).toBe(true);
    expect(missing()).toEqual([]);
  });

  it('counts toward the page’s usage', () => {
    const { s, about, before } = withLink();
    expect(pageLinkReferences(s, about.id)).toBe(before + 1);
  });

  it('follows a route change without being rewritten', () => {
    const { s, about, node } = withLink();
    const next = applyOperations(s, [{ type: 'page.update', pageId: about.id, route: '/our-story/' }]).state;
    const body = (next.pages[next.site.homePageId].nodes[node.id] as InstanceNode).props.body as RichText;
    expect(JSON.stringify(body)).toContain(about.id);
    const page = generateProject(next).get('src/routes/+page.svelte')!;
    expect(page).toContain('"href":"/our-story/"');
    expect(page).not.toContain('"href":"/about/"');
  });

  it('blocks deleting the page, and moves to the replacement', () => {
    const { s, about, node } = withLink();
    expect(() => applyOperations(s, [{ type: 'page.remove', pageId: about.id }])).toThrow(/point to/);
    const contact = pageNamed(s, 'Contact');
    const next = applyOperations(s, [{ type: 'page.remove', pageId: about.id, replacementPageId: contact.id }]).state;
    const body = (next.pages[next.site.homePageId].nodes[node.id] as InstanceNode).props.body as RichText;
    expect(JSON.stringify(body)).toContain(contact.id);
    expect(JSON.stringify(body)).not.toContain(about.id);
  });

  it('is reported when its page is gone', () => {
    const { s, about, node } = withLink();
    const body = (home(s).nodes[node.id] as InstanceNode).props.body as Array<{ spans: Array<{ link?: { target: string } }> }>;
    body[0].spans[1].link!.target = 'pg_gone';
    expect(validateState(s).some((d) => d.code === 'LINK_BROKEN')).toBe(true);
    expect(about.id).not.toBe('pg_gone');
  });

  it('is reported when its page is gone from a rich or list default', () => {
    const s = fresh();
    place(s, 'content.text');
    place(s, 'pricing.plans');
    const gone = { type: 'page', target: 'pg_gone' };
    const broken = () => validateState(s).filter((d) => d.code === 'LINK_BROKEN');
    expect(broken()).toEqual([]);
    const text = s.components['foundation.content.text'];
    (text.properties.body as { default: unknown }).default = [p('Read ', { text: 'this', link: gone })];
    expect(broken()).toEqual([
      expect.objectContaining({
        owner: { kind: 'component', id: text.id },
        message: expect.stringContaining('default “Text” links to a page')
      })
    ]);
    (text.properties.body as { default: unknown }).default = [];
    const plans = s.components['foundation.pricing.plans'];
    const list = plans.properties.plans as unknown as { label: string; default: Array<{ features: unknown }> };
    list.default[0].features = [{ type: 'check', items: [[{ text: 'See more', link: gone }]] }];
    expect(broken()).toEqual([
      expect.objectContaining({
        owner: { kind: 'component', id: plans.id },
        message: expect.stringContaining(`default “${list.label}” links to a page`)
      })
    ]);
    // A link to a page that exists is not reported, and neither is list data that only looks like a link.
    list.default[0].features = [{ type: 'check', items: [[{ text: 'About', link: { type: 'page', target: pageNamed(s, 'About').id } }]] }];
    expect(broken()).toEqual([]);
    const cta = s.components[installComponent(s, 'cta.banner')];
    const [, linkSchema] = Object.entries(cta.properties).find(([, sch]) => sch.type === 'link')!;
    const ctaDefault = linkSchema.default;
    (linkSchema as { default: unknown }).default = gone;
    expect(broken()).toEqual([expect.objectContaining({ owner: { kind: 'component', id: cta.id } })]);
    (linkSchema as { default: unknown }).default = ctaDefault;
    (text.properties.body as { default: unknown }).default = [p({ text: 'file', link: { type: 'document', target: 'asset_gone' } })];
    expect(broken()).toEqual([
      expect.objectContaining({ message: expect.stringContaining('default “Text” links to a document that is no longer in Assets') })
    ]);
    (text.properties.body as { default: unknown }).default = [];
    list.default[0].features = [];
    const data = applyOperations(s, [
      {
        type: 'component.createCode',
        name: 'Data',
        source: '<p>x</p>\n',
        properties: {
          rows: {
            type: 'list',
            label: 'Rows',
            itemLabel: 'Row',
            fields: { type: { type: 'string', label: 'Type' }, target: { type: 'string', label: 'Target' } }
          }
        }
      }
    ]);
    const rows = data.state.components[data.results[0].definitionId as string].properties.rows as unknown as { default: unknown[] };
    rows.default = [{ id: 'r1', type: 'page', target: 'landing' }];
    expect(validateState(data.state).filter((d) => d.code === 'LINK_BROKEN')).toEqual([]);
    // An unplaced code component whose list starts empty, with the link only in the default of a new item's field.
    const r = applyOperations(s, [
      {
        type: 'component.createCode',
        name: 'Notes',
        source: '<p>x</p>\n',
        properties: { notes: { type: 'list', label: 'Notes', itemLabel: 'Note', fields: { body: { type: 'richtext', label: 'Body' } } } }
      }
    ]);
    const code = r.state.components[r.results[0].definitionId as string];
    (code.properties.notes as unknown as { fields: { body: { default: unknown } } }).fields.body.default = [
      p({ text: 'gone', link: gone })
    ];
    const found = validateState(r.state).filter((d) => d.code === 'LINK_BROKEN');
    expect(found).toEqual([
      expect.objectContaining({
        owner: { kind: 'component', id: code.id },
        message: 'Notes: the default “Notes › Body” links to a page that no longer exists.'
      })
    ]);
    expect(found[0]).not.toHaveProperty('nodeId');
  });

  it('flags rich text shown from a property that is not rich text when a project opens', () => {
    const s = fresh();
    const def = managedAs(s, TEXT);
    place(s, 'content.text');
    const invalid = () => validateState(s).filter((d) => d.code === 'BINDING_INVALID');
    expect(invalid()).toEqual([]);
    const [nodeId] = Object.entries(def.tree!.nodes).find(
      ([, n]) => n.kind === 'text' && n.rich && JSON.stringify(n.text) === '{"$prop":"body"}'
    )!;
    def.properties.body = { type: 'string', label: 'Body', default: 'Plain' };
    expect(invalid()).toEqual([
      expect.objectContaining({
        owner: { kind: 'component', id: def.id },
        nodeId,
        message: expect.stringMatching(/string property as its text, which needs a richtext property/)
      })
    ]);
    // A list item field, too.
    const plans = managedAs(s, PRICING);
    const [featuresId] = Object.entries(plans.tree!.nodes).find(
      ([, n]) => n.kind === 'text' && n.rich && JSON.stringify(n.text) === '{"$item":"features"}'
    )!;
    (plans.properties.plans as unknown as { fields: Record<string, unknown> }).fields.features = {
      type: 'string',
      label: 'Features',
      default: ''
    };
    expect(invalid()).toEqual(
      expect.arrayContaining([expect.objectContaining({ owner: { kind: 'component', id: plans.id }, nodeId: featuresId })])
    );
  });

  it('goes through instance and node content operations', () => {
    const { s, about, node } = withLink();
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    const set = applyOperations(s, [
      { type: 'instance.setProp', owner, nodeId: node.id, prop: 'body', value: `**New** [link](${about.route})` }
    ]).state;
    expect((set.pages[s.site.homePageId].nodes[node.id] as InstanceNode).props.body).toEqual([
      p({ text: 'New', strong: true }, ' ', { text: 'link', link: { type: 'page', target: about.id } })
    ]);
    expect(() => applyOperations(s, [{ type: 'instance.setProp', owner, nodeId: node.id, prop: 'body', value: '[x](/missing/)' }])).toThrow(
      /no page or entry has/
    );
    const inserted = applyOperations(s, [{ type: 'node.insert', owner, primitive: 'richtext', text: 'One **two**' }]);
    const id = inserted.results[0].nodeId as string;
    expect(inserted.state.pages[s.site.homePageId].nodes[id]).toMatchObject({
      rich: true,
      text: [p('One ', { text: 'two', strong: true })]
    });
    const edited = applyOperations(inserted.state, [
      { type: 'node.setContent', owner, nodeId: id, field: 'text', value: '- a\n- b' }
    ]).state;
    expect(edited.pages[s.site.homePageId].nodes[id]).toMatchObject({ text: [{ type: 'ul', items: [[{ text: 'a' }], [{ text: 'b' }]] }] });
  });
});

describe('generated rich text', () => {
  it('resolves links and refuses unsafe ones from a hand-edited document', () => {
    const s = fresh();
    const about = pageNamed(s, 'About');
    const value = [
      p(
        { text: 'page', link: { type: 'page', target: about.id, anchor: 'team' } },
        { text: 'gone', link: { type: 'page', target: 'pg_gone' } },
        { text: 'script', link: { type: 'url', target: 'javascript:alert(1)' } },
        { text: 'data', link: { type: 'url', target: 'data:text/html,x' } },
        { text: 'mail', link: { type: 'email', target: 'a b@example.com' } },
        { text: 'phone', link: { type: 'tel', target: '+1 (555) 010' } }
      )
    ];
    const out = resolveRichText(value, { state: s })[0] as { spans: Array<{ text: string; link?: { href: string } }> };
    const by = Object.fromEntries(out.spans.map((x) => [x.text, x.link?.href]));
    expect(by.page).toBe('/about/#team');
    expect(by.gone).toBeUndefined();
    expect(by.script).toBeUndefined();
    expect(by.data).toBeUndefined();
    expect(by.mail).toBe('mailto:a%20b@example.com');
    expect(by.phone).toBe('tel:+1555010');
  });

  it('writes literal rich text through the same resolution', () => {
    const s = fresh();
    const about = pageNamed(s, 'About');
    const r = applyOperations(s, [
      { type: 'node.insert', owner: { kind: 'page', id: s.site.homePageId }, primitive: 'richtext', text: `[go](${about.route})` }
    ]);
    // The home page links to About elsewhere too, so only the element written for this text is read.
    const literal = (state: ProjectState) => {
      const page = generateProject(state).get('src/routes/+page.svelte')!;
      const lines = page.split('\n').filter((l) => l.includes('<SoRichText value={') && l.includes('"text":"go"'));
      expect(lines).toHaveLength(1);
      return lines[0];
    };
    expect(literal(r.state)).toContain('[{"type":"p","spans":[{"text":"go","link":{"href":"/about/"}}]}]');
    expect(literal(r.state)).not.toContain(about.id);
    const moved = applyOperations(r.state, [{ type: 'page.update', pageId: about.id, route: '/our-story/' }]).state;
    expect(literal(moved)).toContain('"link":{"href":"/our-story/"}');
  });

  it('carries no editor runtime in exports', () => {
    const s = fresh();
    place(s, 'content.text', { body: normalizeRichText('A **b** [c](https://example.com/)\n- d', s, 'Body') });
    const files = generateProject(s);
    expect(files.get(`${RUNTIME_DIR}/RichText.svelte`)).not.toMatch(/data-so-|__so|siteorigin-bridge/);
    for (const [path, text] of files) if (path.endsWith('.svelte')) expect(text, path).not.toMatch(/data-so-(node|ctx|items)/);
  });

  it('shows the pricing features as a check list from the schema alone', () => {
    const def = catalogueComponent('foundation', 'pricing.plans')!;
    // Its code shows whatever list the value holds: no node of a design marks it.
    expect(def.tree).toBeUndefined();
    const plans = def.properties.plans as unknown as {
      fields: Record<string, { plainAs?: string }>;
      default: Array<{ features: RichText }>;
    };
    expect(plans.fields.features.plainAs).toBe('check');
    expect(plans.default[0].features[0].type).toBe('check');
  });

  describe('code components', () => {
    const code = (s: ProjectState, source: string, form: Record<string, unknown> = {}) => {
      const r = applyOperations(s, [
        {
          type: 'component.createCode',
          name: 'Note',
          source,
          properties: { body: { type: 'richtext', label: 'Body', default: 'Default **text**', ...form } }
        }
      ]);
      const defId = r.results[0].definitionId as string;
      const node = makeInstance(r.state.components[defId], {
        body: normalizeRichText('A **b** [c](https://example.com/)', r.state, 'Body')
      });
      const page = r.state.pages[r.state.site.homePageId];
      page.nodes[node.id] = node;
      page.rootIds.push(node.id);
      return r.state;
    };

    const helper = `<script>import SoRichText from '#lib/siteorigin/runtime/RichText.svelte'; let { body = [] } = $props();</script><SoRichText value={body} />`;

    it('passes paragraph strings to a property that declares no form, as code components always had', () => {
      const out = generateProject(
        code(fresh(), `<script>let { body = [] } = $props();</script>{#each body as line}<p>{line}</p>{/each}`)
      ).get('src/routes/+page.svelte')!;
      expect(out).toContain('body={["A **b** c"]}');
      // Importing the helper decides nothing: only the declaration does.
      expect(generateProject(code(fresh(), helper)).get('src/routes/+page.svelte')).toContain('body={["A **b** c"]}');
      expect(generateProject(code(fresh(), helper, { codeForm: 'paragraphs' })).get('src/routes/+page.svelte')).toContain(
        'body={["A **b** c"]}'
      );
    });

    it('keeps a declared form as declared', () => {
      const s = code(fresh(), helper, { codeForm: 'paragraphs' });
      expect(Object.values(s.components).find((d) => d.name === 'Note')!.properties.body).toMatchObject({ codeForm: 'paragraphs' });
    });

    it('passes blocks to a property declared to take them', () => {
      const out = generateProject(code(fresh(), helper, { codeForm: 'blocks' })).get('src/routes/+page.svelte')!;
      expect(out).toContain('"href":"https://example.com/"');
      expect(() => code(fresh(), helper, { codeForm: 'html' })).toThrow(/codeForm must be blocks or paragraphs/);
    });

    it('converts a bound value for a nested component written for strings', () => {
      const s = code(fresh(), `<script>let { body = [] } = $props();</script>{#each body as line}<p>{line}</p>{/each}`);
      const inner = Object.values(s.components).find((d) => d.name === 'Note')!;
      const nested = makeInstance(inner, { body: { $prop: 'text' } });
      const outer: ComponentDefinition = {
        ...structuredClone(inner),
        id: 'project.outer',
        componentId: 'project.outer',
        kind: 'managed',
        source: undefined,
        sourcePath: undefined,
        properties: { text: { type: 'richtext', label: 'Text', default: [] } },
        parts: { root: { nodeId: nested.id, label: 'Root' } },
        tree: { rootIds: [nested.id], nodes: { [nested.id]: nested } }
      };
      const out = generateManagedComponent(s, outer, {});
      expect(out).toContain('body={richParagraphs(text)}');
      expect(out).toMatch(/import \{ richParagraphs \} from ".*util\.js"/);
    });
  });
});

/** Just enough HTML parsing to read server-rendered rich text the way the bridge copies the live DOM. */
function domFromHtml(html: string): RichDomNode[] {
  const decode = (t: string) =>
    t
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&');
  const root: { children: RichDomNode[] } = { children: [] };
  const stack: Array<{ children: RichDomNode[] }> = [root];
  for (const m of html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(\/?)([a-z0-9]+)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g)) {
    if (m[5] !== undefined) {
      stack[stack.length - 1].children.push(decode(m[5]));
      continue;
    }
    if (m[1]) {
      stack.pop();
      continue;
    }
    const attrs = Object.fromEntries([...m[3].matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map((a) => [a[1], decode(a[2] ?? '')]));
    const el: Exclude<RichDomNode, string> = { tag: m[2], children: [] };
    if (m[2] === 'ul' && (attrs.class ?? '').split(/\s+/).includes('so-rich--check')) el.check = true;
    // A heading's ID, as the bridge copies it (#6258).
    if (/^h[2-4]$/.test(m[2]) && attrs.id) el.id = attrs.id;
    if (m[2] === 'a' && attrs.href !== undefined) {
      el.href = attrs.href;
      if (attrs.target === '_blank') el.newTab = true;
      // The authored relationships alone, as the bridge copies them (see authoredRels).
      const rel = relsFromAttribute(attrs.rel);
      if (rel.length) el.rel = rel;
    }
    stack[stack.length - 1].children.push(el);
    if (!m[4] && m[2] !== 'br') stack.push(el);
  }
  return root.children;
}

describe('rich text round trip: document, HTML, inline edit, document', () => {
  let dir: string;
  let RichTextView: Component<Record<string, unknown>>;

  beforeAll(async () => {
    mkdirSync(resolve('.tmp'), { recursive: true });
    dir = mkdtempSync(join(resolve('.tmp'), 'richtext-'));
    const build = (source: string, name: string) =>
      compile(source, { filename: `${name}.svelte`, generate: 'server', runes: true })
        .js.code.replace(/'\.\/Link\.svelte'|"\.\/Link\.svelte"/g, "'./Link.js'")
        .replace(/'\.\/Image\.svelte'|"\.\/Image\.svelte"/g, "'./Image.js'")
        .replace(/'\$app\/paths'|"\$app\/paths"/g, "'./paths.js'");
    writeFileSync(join(dir, 'paths.js'), 'export const resolve = (p) => p; export const asset = (p) => p;\n');
    writeFileSync(join(dir, 'Link.js'), build(LINK_SVELTE, 'Link'));
    writeFileSync(join(dir, 'Image.js'), build(IMAGE_SVELTE, 'Image'));
    writeFileSync(join(dir, 'RichText.js'), build(RICHTEXT_SVELTE, 'RichText'));
    RichTextView = (await import(/* @vite-ignore */ join(dir, 'RichText.js'))).default;
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const s = fresh();
  const about = pageNamed(s, 'About');
  const html = (value: RichText) => render(RichTextView, { props: { value: resolveRichText(value, { state: s }), class: 'x' } }).body;
  /** The element's children, as the bridge's copy of the editable root would hold them. */
  const edited = (markup: string) => {
    const [rootEl] = domFromHtml(markup) as Array<Exclude<RichDomNode, string>>;
    return rootEl.children;
  };
  const roundTrip = (value: RichText) => {
    const out = blocksFromDom(edited(html(value)), s.pages);
    expect(out.droppedLinks).toBe(0);
    return out.blocks;
  };

  /** A booking link's words with one of them bold, as the writer and the Content view read it back: the spaces outside every mark. */
  const emphasised = (mark: 'strong' | 'em' | 'code', link: LinkValue) =>
    toRichText([p({ text: 'Arrange your ', link }, { text: 'first', [mark]: true, link }, { text: ' visit', link })]);
  it('keeps a link whose words are partly marked as one link, on the site and read back (#6438)', () => {
    const to: LinkValue = { type: 'page', target: about.id };
    for (const mark of ['strong', 'em', 'code'] as const) {
      const value = emphasised(mark, to);
      expect(value).toEqual([
        p({ text: 'Arrange your ', link: to }, { text: 'first', [mark]: true, link: to }, { text: ' visit', link: to })
      ]);
      const out = html(value).replace(/<!--[\s\S]*?-->/g, '');
      expect(out.match(/<a /g)).toHaveLength(1);
      expect(out.replace(/<[^>]+>/g, '')).toBe('Arrange your first visit');
      expect(out).toContain(`<${mark}>first</${mark}>`);
      // Code is an article's alone: text read back from the canvas holds none.
      if (mark !== 'code') expect(roundTrip(value)).toEqual(value);
    }
  });

  it('keeps neighbouring links to different places, or two to one place marked alike, apart (#6438)', () => {
    const a: LinkValue = { type: 'url', target: 'https://a.example/' };
    const b: LinkValue = { type: 'url', target: 'https://b.example/' };
    const two = normalizeRichText([p({ text: 'one', link: a }, ' ', { text: 'two', strong: true, link: b })], s, 'Body');
    expect(two).toEqual([p({ text: 'one', link: a }, ' ', { text: 'two', strong: true, link: b })]);
    expect(html(two).match(/<a /g)).toHaveLength(2);
    const alike = normalizeRichText([p({ text: 'one', link: a }, ' ', { text: 'two', link: a })], s, 'Body');
    expect(html(alike).match(/<a /g)).toHaveLength(2);
    const words = normalizeRichText([p({ text: 'one', link: a }, ' and ', { text: 'two', strong: true, link: a })], s, 'Body');
    expect(html(words).match(/<a /g)).toHaveLength(2);
  });

  const everything = (): RichText =>
    normalizeRichText(
      [
        { type: 'h3', spans: [{ text: 'A heading with ' }, { text: 'emphasis', em: true }] },
        { type: 'h4', spans: [{ text: 'A smaller one' }] },
        {
          type: 'p',
          spans: [
            { text: 'Plain, ' },
            { text: 'bold', strong: true },
            { text: ', ' },
            { text: 'italic', em: true },
            { text: ', ' },
            { text: 'both', strong: true, em: true },
            { text: ' & <tags> 2 * 3 **literal**.' }
          ]
        },
        {
          type: 'p',
          spans: [
            { text: 'Links: ' },
            { text: 'page', link: { type: 'page', target: about.id } },
            { text: ' ' },
            { text: 'anchor', link: { type: 'page', target: about.id, anchor: 'team' } },
            { text: ' ' },
            { text: 'bold link', strong: true, link: { type: 'url', target: 'https://example.com/a?b=1&c=2', newTab: true } },
            { text: ' ' },
            { text: 'mail', link: { type: 'email', target: 'hi@example.com' } },
            { text: ' ' },
            { text: 'jump', link: { type: 'anchor', target: 'top' } }
          ]
        },
        { type: 'blockquote', spans: [{ text: 'A quote' }] },
        { type: 'ul', items: [[{ text: 'Bullet' }], [{ text: 'With ' }, { text: 'bold', strong: true }]] },
        { type: 'p', spans: [{ text: 'Between lists' }] },
        { type: 'ol', items: [[{ text: 'First' }], [{ text: 'Second' }]] },
        { type: 'p', spans: [{ text: 'And then' }] },
        { type: 'check', items: [[{ text: 'Checked' }, { text: ' link', link: { type: 'page', target: about.id } }]] }
      ],
      s,
      'Body'
    );

  it("renders an article's section headings, and its pictures as figures with their captions (#395)", () => {
    const t = fresh();
    t.assets.assets.img_a = {
      id: 'img_a',
      name: 'Kiln',
      file: 'static/assets/img_a-1a2b3c4d.png',
      mime: 'image/png',
      bytes: 10,
      hash: 'h',
      kind: 'image',
      createdAt: '2026-01-01T00:00:00.000Z',
      width: 800,
      height: 600
    };
    const value: RichText = [
      { type: 'h2', spans: [{ text: 'Firing' }] },
      { type: 'image', assetId: 'img_a', alt: 'The kiln at night', caption: 'Cone 6 & <hot>' },
      { type: 'image', assetId: 'img_a', alt: 'Unseen', decorative: true }
    ];
    const out = render(RichTextView, { props: { value: resolveRichText(value, { state: t }) } }).body.replace(/<!--[\s\S]*?-->/g, '');
    expect(out).toContain('<h2>Firing</h2>');
    expect(out).toMatch(/<figure class="so-rich__figure"><img[^>]*alt="The kiln at night"/);
    expect(out).toContain('<figcaption>Cone 6 &amp; &lt;hot></figcaption>');
    // A decorative picture is described as nothing, and has no caption to show.
    expect(out).toMatch(/<figure class="so-rich__figure"><img[^>]*alt=""[^>]*\/>\s*<\/figure>/);
  });

  /** An article's code, blocks of code, tables, rules and lists inside list items (#1880). */
  const articleExtras = (): RichText => [
    {
      type: 'p',
      spans: [
        { text: 'Run ' },
        { text: 'npm ci', code: true },
        { text: ' then ' },
        { text: 'a < b', code: true, strong: true },
        { text: '.' }
      ]
    },
    { type: 'pre', spans: [{ text: 'if (a < b) {\n\treturn "<x>";\n}\n\n  done();' }] },
    { type: 'hr' },
    {
      type: 'table',
      head: true,
      rows: [
        [[{ text: 'Stage' }], [{ text: 'Temp' }]],
        [[{ text: 'First ' }, { text: 'crack', em: true }], [{ text: '196 °C', link: { type: 'page', target: about.id } }]],
        [[], [{ text: 'line\nbreak' }]]
      ]
    },
    { type: 'table', rows: [[[{ text: 'no' }], [{ text: 'heading' }]]] },
    { type: 'ul', items: [[{ text: 'One' }]] },
    { type: 'ol', depth: 1, items: [[{ text: 'Step a' }], []] },
    { type: 'check', depth: 2, items: [[{ text: 'Deep' }]] },
    { type: 'ol', depth: 1, items: [[{ text: 'Step b' }]] },
    { type: 'ul', items: [[{ text: 'Two' }]] }
  ];

  it('renders a numbered list from the number it begins at (#5978)', () => {
    const ol = (text: string, more = {}) => ({ type: 'ol' as const, items: [[{ text }]], ...more });
    const out = html([ol('a'), ol('b', { start: 5 }), ol('x', { depth: 1, start: 0 }), ol('c'), ol('d', { start: 1 })]).replace(
      /<!--[\s\S]*?-->/g,
      ''
    );
    expect(out).toContain(
      '<ol class="so-rich--number"><li>a</li></ol><ol class="so-rich--number" start="5"><li>b<ol class="so-rich--number" start="0"><li>x</li></ol></li><li>c</li></ol><ol class="so-rich--number" start="1"><li>d</li></ol>'
    );
  });

  it("renders an article's code, blocks of code, tables, rules and lists inside list items (#1880)", () => {
    const out = html(articleExtras()).replace(/<!--[\s\S]*?-->/g, '');
    expect(out).toContain('<code>npm ci</code>');
    expect(out).toContain('<strong><code>a &lt; b</code></strong>');
    expect(out).toContain('<pre class="so-rich__code"><code>if (a &lt; b) {\n\treturn "&lt;x>";\n}\n\n  done();</code></pre>');
    expect(out).toContain('<hr/>');
    expect(out).toMatch(/<thead><tr><th scope="col">Stage<\/th><th scope="col">Temp<\/th><\/tr><\/thead>/);
    expect(out).toContain('<td>First <em>crack</em></td><td><a href="/about/"');
    expect(out).toContain('<td></td><td>line<br/>break</td>');
    // A table without headings has no head.
    expect(out).toMatch(/<table><tbody><tr><td>no<\/td><td>heading<\/td><\/tr><\/tbody><\/table>/);
    // Each list inside an item is drawn inside it, its own kind, and the items after it go on in the same list.
    expect(out).toMatch(
      /<ul class="so-rich--bullet"><li>One<ol class="so-rich--number"><li>Step a<\/li><li><ul class="so-rich--check"><li>Deep<\/li><\/ul><\/li><li>Step b<\/li><\/ol><\/li><li>Two<\/li><\/ul>/
    );
  });

  it('renders a heading’s own ID, keeps it through an inline edit, and gives one ID to one heading (#6258)', () => {
    const value = normalizeRichText(
      [
        { type: 'h3', spans: [{ text: 'Reception times' }], id: 'hours' },
        { type: 'p', spans: [{ text: 'Nine to five.' }] },
        { type: 'h4', spans: [{ text: 'Instrument collection' }], id: 'pickup' },
        { type: 'h4', spans: [{ text: 'Split by the browser' }], id: 'pickup' },
        { type: 'h3', spans: [{ text: 'No ID' }] }
      ],
      s,
      'Body'
    );
    // The second heading with an ID already given keeps none: one ID names one place.
    expect(value).toEqual([
      { type: 'h3', spans: [{ text: 'Reception times' }], id: 'hours' },
      { type: 'p', spans: [{ text: 'Nine to five.' }] },
      { type: 'h4', spans: [{ text: 'Instrument collection' }], id: 'pickup' },
      { type: 'h4', spans: [{ text: 'Split by the browser' }] },
      { type: 'h3', spans: [{ text: 'No ID' }] }
    ]);
    const out = html(value).replace(/<!--[\s\S]*?-->/g, '');
    expect(out).toContain('<h3 id="hours">Reception times</h3>');
    expect(out).toContain('<h4 id="pickup">Instrument collection</h4>');
    expect(out).toContain('<h3>No ID</h3>');
    expect(roundTrip(value)).toEqual(value);
    // Only a heading renders one, and only an ID a link can name: never one written into the page as markup.
    for (const bad of [
      { type: 'p', spans: [{ text: 'x' }], id: 'hours' },
      { type: 'h3', spans: [{ text: 'x' }], id: 'a" onclick="b' },
      { type: 'h3', spans: [{ text: 'x' }], id: '9lives' }
    ])
      expect(() => normalizeRichText([bad], s, 'Body')).toThrow();
    // The text form the Inspector edits writes the ID after the words, and reads it back as the heading's (#6258).
    const text = richTextToMarkdown(value, s.pages);
    expect(text).toContain('### Reception times {#hours}');
    expect(text).toContain('#### Instrument collection {#pickup}');
    expect(normalizeRichText(text, s, 'Body')).toEqual(value);
    // Words that only look like one stay the heading's words, through the text form and back.
    const literal = normalizeRichText([{ type: 'h3', spans: [{ text: 'Use {#hours} here {#x}' }] }], s, 'Body');
    expect(richTextToMarkdown(literal, s.pages)).toBe('### Use {#hours} here {\\#x}');
    expect(normalizeRichText(richTextToMarkdown(literal, s.pages), s, 'Body')).toEqual(literal);
    // A paragraph's words never give it one.
    expect(normalizeRichText('Ends {#hours}', s, 'Body')).toEqual([{ type: 'p', spans: [{ text: 'Ends {#hours}' }] }]);
    expect(() => normalizeRichText([{ type: 'hr', id: 'hours' }], s, 'Body', undefined, { article: true })).toThrow();
    // An edited copy whose heading carries an ID that is not one is read without it.
    expect(blocksFromDom([{ tag: 'h3', id: 'a b', children: ['Words'] }], s.pages).blocks).toEqual([
      { type: 'h3', spans: [{ text: 'Words' }] }
    ]);
  });

  it("names a block of code's language on its code, as highlighters read it, and keeps only a language name (#2236)", () => {
    const out = html([
      { type: 'pre', spans: [{ text: 'ls -la' }], lang: 'bash' },
      { type: 'pre', spans: [{ text: 'plain' }] }
    ]).replace(/<!--[\s\S]*?-->/g, '');
    expect(out).toContain('<pre class="so-rich__code"><code class="language-bash">ls -la</code></pre>');
    expect(out).toContain('<pre class="so-rich__code"><code>plain</code></pre>');
    expect(normalizeRichText([{ type: 'pre', spans: [{ text: 'x' }], lang: 'c++' }], s, 'Body', undefined, { article: true })).toEqual([
      { type: 'pre', spans: [{ text: 'x' }], lang: 'c++' }
    ]);
    // Not a language name, or a language on anything but a block of code: refused, never written into a class.
    expect(() =>
      normalizeRichText([{ type: 'pre', spans: [{ text: 'x' }], lang: 'a" onload="b' }], s, 'Body', undefined, { article: true })
    ).toThrow();
    expect(() => normalizeRichText([{ type: 'p', spans: [{ text: 'x' }], lang: 'js' }], s, 'Body', undefined, { article: true })).toThrow();
  });

  it("reads an article's code, tables, rules and lists inside lists back from the page as they were (#1880)", () => {
    const value = articleExtras();
    const out = blocksFromDom(edited(html(value)), s.pages, { link: (href, newTab, rel) => linkFromTarget(href, s.pages, newTab, rel) });
    expect(out.droppedLinks).toBe(0);
    expect(out.blocks).toEqual(cleanBlocks(value));
    // Outside an article, the same page reads as before: a list inside a list joins it.
    const flat = blocksFromDom(edited(html(value)), s.pages).blocks;
    expect(flat.some((b) => b.type === 'table' || b.type === 'pre' || b.type === 'hr' || ('depth' in b && b.depth))).toBe(false);
  });

  it('renders clean semantic HTML', () => {
    const out = html(everything()).replace(/<!--[\s\S]*?-->/g, '');
    for (const tag of [
      '<h3>',
      '<h4>',
      '<p>',
      '<blockquote>',
      '<ol class="so-rich--number">',
      '<ul class="so-rich--bullet">',
      '<ul class="so-rich--check">',
      '<strong><em>both</em></strong>'
    ])
      expect(out, tag).toContain(tag);
    expect(out).toContain('&lt;tags>');
    expect(out).toContain('href="/about/#team"');
    expect(out).toContain('target="_blank"');
    expect(out).toContain('rel="noopener noreferrer"');
    expect(out).not.toMatch(/data-so-/);
  });

  it('comes back unchanged, so opening and leaving an edit changes nothing', () => {
    const value = everything();
    expect(roundTrip(value)).toEqual(value);
  });

  it('renders what a link says about another site after a new tab’s tokens, and reads it back from the page (#582)', () => {
    const value = normalizeRichText(
      [
        {
          type: 'p',
          spans: [
            {
              text: 'Paid',
              strong: true,
              link: { type: 'url', target: 'https://shop.example/', newTab: true, rel: ['ugc', 'sponsored', 'ugc'] }
            },
            { text: 'review', em: true, link: { type: 'url', target: 'https://shop.example/', newTab: true, rel: ['ugc'] } },
            { text: ', ' },
            { text: 'cited', link: { type: 'url', target: 'https://cite.example/', rel: ['nofollow'] } },
            { text: ' and ' },
            { text: 'plain', link: { type: 'url', target: 'https://plain.example/' } }
          ]
        }
      ],
      s,
      'Body'
    );
    const out = html(value).replace(/<!--[\s\S]*?-->/g, '');
    expect(out).toMatch(
      /<a href="https:\/\/shop\.example\/" class="so-link" target="_blank" rel="noopener noreferrer sponsored ugc"><strong>Paid<\/strong><\/a>/
    );
    expect(out).toMatch(
      /<a href="https:\/\/shop\.example\/" class="so-link" target="_blank" rel="noopener noreferrer ugc"><em>review<\/em><\/a>/
    );
    expect(out).toContain('<a href="https://cite.example/" class="so-link" rel="nofollow">cited</a>');
    // A link that says nothing has no rel at all, as before.
    expect(out).toContain('<a href="https://plain.example/" class="so-link">plain</a>');
    // Typing beside them on the canvas sends the whole text back: each keeps its own, never the site's tokens.
    expect(roundTrip(value)).toEqual(value);
  });

  it('gives a link a new tab’s tokens however it was given the new tab, each token once (#582)', async () => {
    const LinkView = (await import(/* @vite-ignore */ join(dir, 'Link.js'))).default as Component<Record<string, unknown>>;
    const rel = (link: Record<string, unknown>) =>
      render(LinkView, { props: { link } })
        .body.match(/<a [^>]*>/)![0]
        .match(/ rel="([^"]*)"/)?.[1];
    const href = 'https://shop.example/';
    // A code component that opens a resolved link in a new tab ({ ...link, newTab: true }).
    expect(rel({ href, newTab: true, rel: 'sponsored' })).toBe('noopener noreferrer sponsored');
    expect(rel({ href, newTab: true, rel: 'noopener noreferrer ugc' })).toBe('noopener noreferrer ugc');
    expect(rel({ href, rel: 'nofollow' })).toBe('nofollow');
    expect(rel({ href, newTab: true })).toBe('noopener noreferrer');
    expect(rel({ href })).toBeUndefined();
  });

  it('keeps an edit to the words, with the marks and links around it', () => {
    const value = normalizeRichText(`Read **our** [story](${about.route}).`, s, 'Body');
    const dom = edited(html(value)) as Array<Exclude<RichDomNode, string>>;
    dom[0].children[0] = 'Now read ';
    const next = blocksFromDom(dom, s.pages).blocks;
    expect(next).toEqual([
      p('Now read ', { text: 'our', strong: true }, ' ', { text: 'story', link: { type: 'page', target: about.id } }, '.')
    ]);
    expect(normalizeRichText(next, s, 'Body')).toEqual(next);
  });

  it('keeps a page link’s ID through a route change after an inline edit', () => {
    const state = structuredClone(s);
    const value = normalizeRichText(`[story](${about.route})`, state, 'Body');
    const back = blocksFromDom(
      edited(render(RichTextView, { props: { value: resolveRichText(value, { state }) } }).body),
      state.pages
    ).blocks;
    const moved = applyOperations(state, [{ type: 'page.update', pageId: about.id, route: '/renamed/' }]).state;
    expect(resolveRichText(back, { state: moved })[0]).toEqual({ type: 'p', spans: [{ text: 'story', link: { href: '/renamed/' } }] });
  });

  it('renders a line break as <br> inside its block, and reads it back the same', () => {
    const value = normalizeRichText(
      [
        { type: 'p', spans: [{ text: 'Harbour Lane Studio\n12 Quay Street\nPort Town' }] },
        {
          type: 'p',
          spans: [
            { text: 'A ' },
            { text: 'bold\nbreak', strong: true, link: { type: 'url', target: 'https://example.com/' } },
            { text: '\nB\n\n' }
          ]
        },
        { type: 'p', spans: [{ text: 'a\nb', strong: true, em: true }, { text: '\nOne break at the end\n' }] },
        { type: 'ul', items: [[{ text: '\nOne' }], [{ text: 'Two\n' }]] }
      ],
      s,
      'Body'
    );
    const out = html(value).replace(/<!--[\s\S]*?-->/g, '');
    expect(out).toContain('<li>Two<br/><br/></li>');
    expect(out).toContain('<p>Harbour Lane Studio<br/>12 Quay Street<br/>Port Town</p>');
    expect(out).toContain('<strong>bold<br/>break</strong>');
    expect(out).toContain('<strong><em>a<br/>b</em></strong>');
    // A block that ends with a break shows the empty line after it: one more <br>, as a browser needs.
    expect(out).toContain('B<br/><br/><br/></p>');
    expect(out).toContain('end<br/><br/></p>');
    expect(out).toContain('<li><br/>One</li>');
    expect(out.match(/<p>/g)).toHaveLength(3);
    expect(roundTrip(value)).toEqual(value);
  });

  it('renders the older form code components may still pass, with the list as its root', () => {
    const markup = (props: Record<string, unknown>) =>
      render(RichTextView, { props })
        .body.replace(/<!--[\s\S]*?-->/g, '')
        .replace(/>\s+</g, '><')
        .trim();
    // Selectors such as `.x > li` were written against this root.
    expect(markup({ paragraphs: ['With **bold**', 'Second'], list: 'check', class: 'x', id: 'f' })).toBe(
      '<ul class="so-rich so-rich--check x" id="f"><li>With <strong>bold</strong></li><li>Second</li></ul>'
    );
    expect(markup({ paragraphs: ['One'], list: 'bullet', class: 'x' })).toBe('<ul class="so-rich so-rich--bullet x"><li>One</li></ul>');
    // Paragraphs and items of the same kind of list keep that form; anything else shows as written.
    expect(markup({ value: [p('A'), { type: 'check', items: [[{ text: 'B' }]] }], list: 'check' })).toBe(
      '<ul class="so-rich so-rich--check"><li>A</li><li>B</li></ul>'
    );
    expect(markup({ value: [p('A'), { type: 'ul', items: [[{ text: 'B' }]] }], list: 'bullet' })).toBe(
      '<ul class="so-rich so-rich--bullet"><li>A</li><li>B</li></ul>'
    );
    expect(markup({ value: [{ type: 'h3', spans: [{ text: 'T' }] }, p('A')], list: 'check', class: 'x' })).toBe(
      '<div class="so-rich x"><h3>T</h3><p>A</p></div>'
    );
    expect(markup({ value: [{ type: 'ul', items: [[{ text: 'B' }]] }], list: 'check' })).toBe(
      '<div class="so-rich"><ul class="so-rich--bullet"><li>B</li></ul></div>'
    );
    expect(markup({ value: [], list: 'check', class: 'x' })).toBe('<ul class="so-rich so-rich--check x"></ul>');
    expect(markup({ paragraphs: ['One', '*Two*'], class: 'x' })).toBe('<div class="so-rich x"><p>One</p><p><em>Two</em></p></div>');
  });

  it('refuses an unsafe address that reaches the helper from a code component', () => {
    const spans = ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,x', 'vbscript:x', ' javascript:alert(1)'].map(
      (href, i) => ({ text: `t${i} `, link: { href } })
    );
    const out = render(RichTextView, {
      props: { value: [{ type: 'p', spans: [...spans, { text: 'ok', link: { href: '/about/' } }] }] }
    }).body;
    expect(out).not.toMatch(/script:|data:|href=" /i);
    for (let i = 0; i < spans.length; i++) expect(out).toContain(`t${i} `);
    expect(out).toContain('href="/about/"');
  });

  it('keeps the helpers free of editor code', () => {
    for (const text of [RICHTEXT_SVELTE, LINK_SVELTE, IMAGE_SVELTE, UTIL_JS]) expect(text).not.toMatch(/data-so-|bridge|builderTest/);
  });
});

describe("an article's code, tables, rules and lists inside lists (#1880)", () => {
  const s = fresh();
  const pages = Object.fromEntries(Object.values(s.pages).map((p) => [p.id, { id: p.id, route: p.route }]));
  const read = (text: string) => parseRichText(text, { markdown: true, articles: true, link: (t, n, r) => linkFromTarget(t, pages, n, r) });
  const write = (blocks: RichText) => richTextToMarkdown(blocks, pages);

  const value: RichText = cleanBlocks([
    {
      type: 'p',
      spans: [
        { text: 'Use ' },
        { text: 'a `tick`', code: true },
        { text: ', ' },
        { text: '`', code: true },
        { text: ' and ' },
        { text: 'x|y', code: true, em: true },
        { text: ' with *stars* and `ticks`.' }
      ]
    },
    { type: 'pre', spans: [{ text: '```\n- not a list\n---\n| not | a table |\n\tindented  twice' }] },
    { type: 'pre', spans: [{ text: 'int main();\n```' }], lang: 'c++' },
    { type: 'hr' },
    { type: 'p', spans: [{ text: '---' }] },
    { type: 'p', spans: [{ text: '| starts with a pipe' }] },
    { type: 'p', spans: [{ text: '```js is not a fence' }] },
    {
      type: 'table',
      head: true,
      rows: [
        [[{ text: 'A | B' }], [{ text: 'Code' }]],
        [[{ text: 'two\nlines' }, { text: ' bold', strong: true }], [{ text: 'a|b', code: true }]],
        [[], [{ text: 'last' }]]
      ]
    },
    { type: 'table', rows: [[[{ text: 'no heading' }], []]] },
    { type: 'ul', items: [[{ text: 'Top' }]] },
    { type: 'ol', depth: 1, items: [[{ text: 'Inner' }, { text: ' broken\nline' }], []] },
    { type: 'check', depth: 2, items: [[{ text: 'Deepest' }]] },
    { type: 'ul', items: [[{ text: 'After' }]] }
  ]);

  it('writes and reads the text form back to the same blocks', () => {
    const text = write(value);
    expect(read(text)).toEqual(value);
    // Written as people read Markdown: fences, pipes, a rule and indented items.
    expect(text).toContain('````\n```\n- not a list');
    // A block of code's language follows its opening fence (#2236).
    expect(text).toContain('````c++\nint main();\n```\n````');
    expect(text).toContain('\n---\n');
    expect(text).toContain('| A \\| B | Code |\n| --- | --- |');
    expect(text).toContain('| --- | --- |\n| no heading |  |');
    expect(text).toContain('- Top\n\n  1. Inner');
    expect(text).toContain('    - [x] Deepest');
  });

  it("writes cells and code that look like the text form's own marks so they read back as they were", () => {
    const tricky: RichText = cleanBlocks([
      { type: 'table', head: true, rows: [[[{ text: '---' }]], [[{ text: ':--' }]], [[{ text: 'a<br>b' }]]] },
      { type: 'table', rows: [[[{ text: '---' }], [{ text: '-5' }]]] },
      { type: 'p', spans: [{ text: 'x**y', code: true, strong: true }, { text: ' and ' }, { text: 'a*b*', code: true, em: true }] }
    ]);
    expect(read(write(tricky))).toEqual(tricky);
  });

  it('refuses a table larger than a table holds, counted with every row as wide as the widest', () => {
    const rows = [Array.from({ length: 30 }, () => [{ text: 'x' }]), ...Array.from({ length: 167 }, () => [[{ text: 'y' }]])];
    expect(() => normalizeRichText([{ type: 'table', rows }], s, 'Body', undefined, { article: true })).toThrow(
      'a table has at most 30 columns and 5000 cells'
    );
    // Empty cells past what a table holds are no columns of it: the words in it stay.
    const trailing = [Array.from({ length: 5001 }, () => []), ...Array.from({ length: 39 }, () => [[]]), [[{ text: 'kept' }]]];
    expect(normalizeRichText([{ type: 'table', rows: trailing }], s, 'Body', undefined, { article: true })[0]).toMatchObject({
      type: 'table',
      rows: expect.arrayContaining([expect.arrayContaining([[{ text: 'kept' }]])])
    });
    const wide = [Array.from({ length: 31 }, (_, i) => [{ text: String(i) }])];
    expect(() => normalizeRichText([{ type: 'table', rows: wide }], s, 'Body', undefined, { article: true })).toThrow(
      'a table has at most 30 columns'
    );
  });

  it('reads body lines side by side together in an article, a break or a table without headings still starting afresh', () => {
    const body = (lines: string[]) => normalizeRichText(lines, s, 'Body', undefined, { article: true });
    expect(body(['A\\', 'B'])).toEqual([
      { type: 'p', spans: [{ text: 'A\n' }] },
      { type: 'p', spans: [{ text: 'B' }] }
    ]);
    const headless = '| --- | --- |\n| a | b |';
    expect(body([headless, headless]).filter((b) => b.type === 'table')).toHaveLength(2);
    // Inside a fence, a line ending in a backslash or looking like a line of dashes is code like any other.
    expect(body(['```sh', 'echo a\\', '| --- |', '```'])).toEqual([{ type: 'pre', spans: [{ text: 'echo a\\\n| --- |' }], lang: 'sh' }]);
    // A line going on from a break is no table row, so the next line still starts afresh.
    expect(body(['Intro\\\n| continuation\\', '## New section']).map((b) => b.type)).toEqual(['p', 'h2']);
    // A table row ending in a backslash is a row like any other.
    expect(body(['| Header |', '| --- |', '| path\\', '| keep |']).filter((b) => b.type === 'table')).toHaveLength(1);
    // A long block of code sent a line at a time is read once, not again for every line.
    const started = performance.now();
    expect(body(['```', ...Array.from({ length: 2000 }, (_, i) => `line ${i} ${'x'.repeat(40)}`), '```'])[0].type).toBe('pre');
    expect(performance.now() - started).toBeLessThan(2000);
    expect(body(['- One', '  - Two'])).toEqual([
      { type: 'ul', items: [[{ text: 'One' }]] },
      { type: 'ul', depth: 1, items: [[{ text: 'Two' }]] }
    ]);
  });

  it('keeps the words a list item has after a list inside it in that item', () => {
    const read = blocksFromDom(
      [
        {
          tag: 'ol',
          children: [
            { tag: 'li', children: ['Before', { tag: 'ul', children: [{ tag: 'li', children: ['Child'] }] }, 'After'] },
            { tag: 'li', children: ['Next'] }
          ]
        }
      ],
      pages,
      { link: () => null }
    );
    expect(read.blocks).toEqual([
      { type: 'ol', items: [[{ text: 'Before\nAfter' }]] },
      { type: 'ul', depth: 1, items: [[{ text: 'Child' }]] },
      { type: 'ol', items: [[{ text: 'Next' }]] }
    ]);
  });

  it('reads the forms only in an article: elsewhere they stay words', () => {
    const plain = parseRichText('```\ncode\n```\n\n---\n\n| a | b |\n\n- top\n  - inner\n\nwith `ticks`', { markdown: true });
    expect(plain.some((b) => b.type !== 'p' && b.type !== 'ul')).toBe(false);
    expect(plain.find((b) => b.type === 'ul')).toEqual({ type: 'ul', items: [[{ text: 'top' }], [{ text: 'inner' }]] });
    expect(richTextToPlain(plain)).toContain('with `ticks`');
  });

  it("is refused outside a collection entry's text, each with what it is", () => {
    for (const [block, what] of [
      [{ type: 'pre', spans: [{ text: 'x' }] }, 'blocks of code'],
      [{ type: 'hr' }, 'horizontal rules'],
      [{ type: 'table', rows: [[[{ text: 'x' }]]] }, 'tables'],
      [{ type: 'p', spans: [{ text: 'x', code: true }] }, 'code'],
      [
        [
          { type: 'ul', items: [[{ text: 'a' }]] },
          { type: 'ul', depth: 1, items: [[{ text: 'b' }]] }
        ],
        'lists inside list items'
      ]
    ] as const) {
      const input = Array.isArray(block) ? block : [block];
      expect(() => normalizeRichText(input, s, 'Body'), what).toThrow(`Body: ${what} can only be placed in a collection entry's text.`);
      expect(normalizeRichText(input, s, 'Body', undefined, { article: true }).length).toBeGreaterThan(0);
    }
    // Typed as text, an article reads them; other text keeps the words.
    expect(normalizeRichText('```\nx\n```', s, 'Body', undefined, { article: true })).toEqual([{ type: 'pre', spans: [{ text: 'x' }] }]);
    expect(normalizeRichText('```\nx\n```', s, 'Body')).toEqual([
      { type: 'p', spans: [{ text: '```' }] },
      { type: 'p', spans: [{ text: 'x' }] },
      { type: 'p', spans: [{ text: '```' }] }
    ]);
    // A block of code holds plain text only.
    expect(() =>
      normalizeRichText([{ type: 'pre', spans: [{ text: 'x', strong: true }] }], s, 'Body', undefined, { article: true })
    ).toThrow('a block of code holds plain text only');
  });

  it('keeps its blocks canonical: depths one level at a time, an empty item that holds a list, square tables, code as written', () => {
    expect(
      cleanBlocks([
        { type: 'p', spans: [{ text: 'p' }] },
        { type: 'ul', depth: 2, items: [[{ text: 'a' }], []] },
        { type: 'ol', depth: 5, items: [[{ text: 'b' }]] }
      ])
    ).toEqual([
      { type: 'p', spans: [{ text: 'p' }] },
      { type: 'ul', items: [[{ text: 'a' }], []] },
      { type: 'ol', depth: 1, items: [[{ text: 'b' }]] }
    ]);
    // An item with no words is left out where no deeper list follows it.
    expect(cleanBlocks([{ type: 'ul', items: [[{ text: 'a' }], []] }])).toEqual([{ type: 'ul', items: [[{ text: 'a' }]] }]);
    expect(cleanBlocks([{ type: 'table', rows: [[[{ text: 'a' }]], [[], [{ text: '  b ' }]], [[]]] }])).toEqual([
      {
        type: 'table',
        rows: [
          [[{ text: 'a' }], []],
          [[], [{ text: 'b' }]]
        ]
      }
    ]);
    expect(cleanBlocks([{ type: 'table', rows: [[[], []]] }])).toEqual([]);
    expect(cleanBlocks([{ type: 'pre', spans: [{ text: '\r\n  \n  a  \r\n\tb \n\n' }] }])).toEqual([
      { type: 'pre', spans: [{ text: '  a  \n\tb' }] }
    ]);
    expect(cleanBlocks([{ type: 'pre', spans: [{ text: ' \n ' }] }])).toEqual([]);
    // Code within a line is one line, and stays apart from the words beside it.
    expect(cleanBlocks([{ type: 'p', spans: [{ text: 'a ' }, { text: ' x\ny ', code: true }, { text: 'b' }] }])).toEqual([
      { type: 'p', spans: [{ text: 'a ' }, { text: 'x y', code: true }, { text: ' b' }] }
    ]);
    // Lists side by side join only at the same depth.
    expect(
      mergeLists([
        { type: 'ul', items: [[{ text: 'a' }]] },
        { type: 'ul', depth: 1, items: [[{ text: 'b' }]] },
        { type: 'ul', depth: 1, items: [[{ text: 'c' }]] }
      ])
    ).toEqual([
      { type: 'ul', items: [[{ text: 'a' }]] },
      { type: 'ul', depth: 1, items: [[{ text: 'b' }], [{ text: 'c' }]] }
    ]);
  });

  it("keeps a synced custom field's rich text to the forms such a field takes", () => {
    const html =
      '<h2>T</h2><p>Use <code>x</code></p><pre>a\n b</pre><hr><table><tr><th>A</th><th>B</th></tr><tr><td></td><td>c</td></tr></table><ul><li>i<ul><li>j</li></ul></li></ul>';
    const value = fieldValue(html, 'richtext') as RichText;
    expect(value).toEqual([
      { type: 'h3', spans: [{ text: 'T' }] },
      { type: 'p', spans: [{ text: 'Use x' }] },
      { type: 'p', spans: [{ text: 'a\nb' }] },
      { type: 'p', spans: [{ text: 'A · B' }] },
      { type: 'p', spans: [{ text: 'c' }] },
      { type: 'ul', items: [[{ text: 'i' }], [{ text: 'j' }]] }
    ]);
    // A value the field takes as it is.
    expect(() => normalizeRichText(value, s, 'Bio')).not.toThrow();
  });

  it('gives plain text and paragraph strings their words', () => {
    expect(richTextToPlain(value)).toContain('A | B Code\ntwo\nlines bold a|b\n last');
    expect(richTextToPlain([{ type: 'hr' }, { type: 'p', spans: [{ text: 'x' }] }])).toBe('x');
    expect(richTextToParagraphs([{ type: 'table', rows: [[[{ text: 'a' }], [{ text: 'b', strong: true }]]] }, { type: 'hr' }])).toEqual([
      'a **b**'
    ]);
  });
});

describe('withoutArticleForms', () => {
  const blocks: RichText = [
    { type: 'h2', spans: [{ text: 'Details', link: { type: 'url', target: 'https://example.com/' } }] },
    { type: 'h3', spans: [{ text: 'More' }] }
  ];
  it('makes a section heading a heading of the next level, unless the caller keeps section headings (#2773)', () => {
    expect(withoutArticleForms(blocks).map((b) => b.type)).toEqual(['h3', 'h3']);
    expect(withoutArticleForms(blocks, { keepSectionHeadings: true })).toEqual(blocks);
  });
});
