/** The Inspector's rich text field read for drawing (#6749): the words it draws are the words the page shows. */
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { linkFromTarget, parseRichText, type RichPages, type RichSpan } from '../../src/shared/richtext';
import { paintText, wholeSelection, type PaintLine } from '../../src/renderer/src/lib/rich-paint';
import { listState } from '../../src/renderer/src/lib/richtext-commands';
// @ts-expect-error TS6142: the Node type-check project sets no --jsx; Vitest compiles the component itself.
import { RichReading } from '../../src/renderer/src/components/RichTextPaint';

const pages: RichPages = { about: { id: 'about', route: '/about/' } };

/** Each block's words as the parser reads them, an item a block of its own. */
function parsedWords(text: string): string[] {
  const join = (spans: RichSpan[]) => spans.map((s) => s.text).join('');
  return parseRichText(text, { markdown: true, link: (to, n, r) => linkFromTarget(to, pages, n, r) }).flatMap((b) =>
    'items' in b ? b.items.map(join) : 'spans' in b ? [join(b.spans)] : []
  );
}

/** Each block's words as the field draws them for reading, its lines after a break joined by one. */
function drawnWords(text: string): string[] {
  const out: string[][] = [];
  const words = (l: PaintLine) =>
    l.runs
      .filter((r) => r.kind === 'text')
      .map((r) => text.slice(r.from, r.to))
      .join('');
  for (const l of paintText(text, pages).lines) {
    if (l.rest && out.length) out[out.length - 1].push(words(l));
    else out.push([words(l)]);
  }
  return out.map((b) => b.join('\n')).filter((w) => w.trim());
}

const runAt = (text: string, find: string) => {
  const at = text.indexOf(find);
  return paintText(text, pages)
    .lines.flatMap((l) => l.runs)
    .find((r) => r.kind === 'text' && at >= r.from && at < r.to);
};

describe('paintText', () => {
  const cases: Record<string, string> = {
    'links, emphasis and a list': [
      'We keep our team **deliberately small**. Read [how we work](/about/) or [email us](mailto:hello@example.com).',
      '',
      '- Listen first',
      '- Plan the budget',
      '',
      'Ask for a *free first visit*.'
    ].join('\n'),
    'a run of three closing an inner mark': '**Open *today***',
    'runs the field wrote apart': '**A**\\|*B*',
    'a subheading with an ID': '### Services {#services}',
    'escaped stars': 'An \\*offer\\* and 5\\* reviews in [our *guide*](/about/)',
    'a phrase across a line break': '**Open Monday\\\nto Friday** and [see us\\\nsoon](/about/)',
    'an emoji before a link and in a mark': 'Open 🎉 [now](/about/) and **party 🎈 time**',
    'numbered lists, quotes and plain separators': '1. One\n2. Two\n\n> Said once\n\n\\|- not an item'
  };
  for (const [name, text] of Object.entries(cases))
    it(`draws the words the page shows: ${name}`, () => {
      expect(drawnWords(text)).toEqual(parsedWords(text));
    });

  it('marks the words bold and italic as the parser does', () => {
    const text = '**Open *today*** and *also*';
    expect(runAt(text, 'Open')).toMatchObject({ bold: true });
    expect(runAt(text, 'Open')?.italic).toBeUndefined();
    expect(runAt(text, 'today')).toMatchObject({ bold: true, italic: true });
    expect(runAt(text, 'also')).toMatchObject({ italic: true });
    expect(runAt(text, ' and')?.bold).toBeUndefined();
  });

  it('reads bold and a link across a line break, as one block', () => {
    const text = '**Open Monday\\\nto Friday** at [the\\\nstudio](/about/)';
    expect(runAt(text, 'to Friday')).toMatchObject({ bold: true });
    expect(runAt(text, 'studio')).toMatchObject({ link: '/about/' });
    expect(paintText(text, pages).lines.map((l) => l.rest)).toEqual([false, true, true]);
  });

  it('keeps every character in one run, at its UTF-16 place, with emoji', () => {
    const text = 'Open 🎉 [now](/about/) **🎈**';
    const runs = paintText(text, pages).lines[0].runs;
    expect(runs[0].from).toBe(0);
    for (let i = 1; i < runs.length; i++) expect(runs[i].from).toBe(runs[i - 1].to);
    expect(runs.at(-1)!.to).toBe(text.length);
    expect(runAt(text, '🎈')).toMatchObject({ bold: true });
  });

  it('draws a heading ID and a break as writing, not words', () => {
    const { lines } = paintText('### Services {#services}', pages);
    const id = lines[0].runs.find((r) => r.from === '### Services'.length);
    expect(id?.kind).toBe('prefix');
  });
});

describe('wholeSelection', () => {
  const text = 'Read [how we work](/about/) or **call us** today';
  const { groups } = paintText(text, pages);
  const at = (find: string, end = false) => text.indexOf(find) + (end ? find.length : 0);

  it('takes a link’s writing with its words when the selection runs to their end from outside', () => {
    const [from, to] = wholeSelection(groups, at('Read'), at('how we work', true));
    expect(text.slice(from, to)).toBe('Read [how we work](/about/)');
  });

  it('takes a mark’s opening writing when the selection runs from its words’ start to after them', () => {
    const [from, to] = wholeSelection(groups, at('call us'), at(' today', true));
    expect(text.slice(from, to)).toBe('**call us** today');
  });

  it('keeps exactly the words selected through the middle of a link, or within its words', () => {
    expect(wholeSelection(groups, at('Read'), at('how', true))).toEqual([at('Read'), at('how', true)]);
    expect(wholeSelection(groups, at('how'), at('how we work', true))).toEqual([at('how'), at('how we work', true)]);
  });
});

describe('listState', () => {
  it('says which item of how many the caret is in', () => {
    const text = 'Intro\n\n- One\n- Two\n- Three';
    expect(listState({ text, start: text.indexOf('Two'), end: text.indexOf('Two') })).toMatchObject({ index: 1, count: 3 });
    expect(listState({ text, start: 0, end: 0 })).toMatchObject({ item: false, count: 0 });
  });
});

describe('RichReading', () => {
  const html = (text: string, target?: [number, number]) =>
    renderToStaticMarkup(createElement(RichReading, { text, lines: paintText(text, pages).lines, target }));

  it('shows the words without their writing: lists, links and marks', () => {
    const out = html('We are **small**. Read [how we work](/about/).\n\n- One\n- Two');
    expect(out).not.toMatch(/\*\*|\]\(|\/about\//);
    expect(out).toContain('<ul class="rr-list rr-ul">');
    expect(out).toMatch(/class="rp-text rp-b"[^>]*>small</);
    expect(out).toMatch(/class="rp-text rp-link"[^>]*>how we work</);
  });

  it('keeps a numbered list’s own start, 0 included, and begins another list on a new mark', () => {
    expect(html('0. Zero\n1. One')).toContain('start="0"');
    expect(html('1. One\n2. Two\n1) Again').match(/<ol/g)).toHaveLength(2);
  });

  it('marks the words a link row is for', () => {
    const text = 'Read [how we work](/about/) now';
    expect(html(text, [text.indexOf('how'), text.indexOf('how') + 'how we work'.length])).toMatch(/rr-target[^>]*>how we work</);
  });
});
