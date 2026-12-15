/**
 * Places in an article's text that links go to (#6187): the IDs a source's page gave its headings and footnotes are kept
 * as it is read, written back as they were by every editor that holds the text, and rendered where a link finds them.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState, RichText } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { cleanBlocks, linkFromTarget, localPlaceId, parseRichText, richTextToMarkdown, textPlaces } from '@shared/richtext';
import { convertBlock, insertText, normalizeRun, setMark, splitRun } from '@shared/editorial/runs';
import { RICH_TEXT_SCHEMA } from '@shared/editorial/content';
import { fromEditorialRichText, toEditorialRichText } from '@engine/editorial-values';
import { generateProject } from '@generator/index';
import { sectionLinkIssues } from '@generator/checks';
import { generateArchive } from '@generator/archive';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { htmlRichText } from '../../src/main/sources/richtext';
import { liveBodyFromCopy } from '../../src/renderer/src/lib/post-live';

const read = (html: string) => htmlRichText(html, { dropped: 0, base: 'https://ghost.example/a/', places: true });
const ids = (text: RichText) => textPlaces(text).map((p) => p.id);

/** Two notes in one paragraph, each with the way back from it, as a Markdown card of Ghost's writes them. */
const NOTES = read(
  '<h2 id="notes">Notes</h2><p>One<sup class="footnote-ref"><a href="#fn1" id="fnref1">1</a></sup> and two<sup class="footnote-ref"><a href="#fn2" id="fnref2">2</a></sup>.</p>' +
    '<ol><li id="fn1" class="footnote-item"><p>First. <a href="#fnref1">Back</a></p></li><li id="fn2"><p><strong>Second</strong>.</p></li></ol>'
);

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const entry = (entryId: string, body: RichText): EditOperation =>
  ({
    type: 'entry.create',
    collectionId: 'posts',
    entryId,
    title: entryId,
    publishedAt: '2026-05-01',
    draft: false,
    body
  }) as EditOperation;
const site = (...ops: EditOperation[]) =>
  run(
    createStarterState('blank', 'Places', false),
    { type: 'collection.create', collectionId: 'posts', name: 'Posts', route: '/blog/' } as EditOperation,
    ...ops
  );

describe('the places a source’s article has', () => {
  it('are its headings’ and those within its lines, two in one paragraph each at its own words', () => {
    expect(textPlaces(NOTES)).toEqual([
      { id: 'notes', words: 'Notes', heading: true },
      { id: 'fnref1', words: expect.stringMatching(/^¹ and two/) as unknown as string, heading: false },
      { id: 'fnref2', words: expect.stringMatching(/^²/) as unknown as string, heading: false },
      { id: 'fn1', words: expect.stringMatching(/^First/) as unknown as string, heading: false },
      { id: 'fn2', words: expect.stringMatching(/^Second/) as unknown as string, heading: false }
    ]);
  });

  it('keep an empty anchor’s for the words after it, one ID once, and none in a field’s text', () => {
    expect(ids(read('<p>Before</p><a name="visit"></a><p>Visit us</p>'))).toEqual(['visit']);
    expect(read('<p>Before</p><a name="visit"></a><p>Visit us</p>')[1]).toEqual({ type: 'p', spans: [{ text: 'Visit us', id: 'visit' }] });
    expect(ids(read('<h2 id="a">A</h2><h2 id="a">Again</h2><p id="a">And again</p>'))).toEqual(['a']);
    expect(ids(read('<table><tr><td id="cell">A cell</td></tr></table>'))).toEqual(['cell']);
    // A note's own, not that of the list it begins.
    expect(ids(read('<section id="footnotes"><ol><li id="fn1">First note</li><li id="fn2">Second</li></ol></section>'))).toEqual([
      'fn1',
      'fn2'
    ]);
    expect(ids(read('<table id="notes"><tr><td id="fn1">First note</td></tr></table>'))).toEqual(['fn1']);
    expect(ids(htmlRichText('<h2 id="a">A</h2><p id="b">B</p>'))).toEqual([]);
  });

  it('are named as a link here can name them, the same each time', () => {
    expect(localPlaceId('plans')).toBe('plans');
    expect(localPlaceId('2026-plans')).toBe('s-2026-plans');
    const names = ['fn:1', 'fn-1', 'fn.1', 'über-uns', 'x'.repeat(80), 'x'.repeat(81), '日本'].map((id) => localPlaceId(id)!);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).toMatch(/^[A-Za-z][\w-]{0,60}$/);
    expect(localPlaceId('')).toBeUndefined();
    expect(localPlaceId('two words')).toBeUndefined();
    expect(ids(read('<h2 id="2026-plans">Plans</h2>'))).toEqual(['s-2026-plans']);
  });
});

describe('a place through each editor of the text', () => {
  it('is kept by the text form', () => {
    const text = richTextToMarkdown(NOTES, {});
    expect(cleanBlocks(parseRichText(text, { markdown: true, articles: true, link: (t, n, r) => linkFromTarget(t, {}, n, r) }))).toEqual(
      NOTES
    );
  });

  it('is kept by a contributor’s brief and the runs its editor works on', () => {
    const brief = toEditorialRichText(NOTES);
    expect(RICH_TEXT_SCHEMA.safeParse(brief).success).toBe(true);
    expect(fromEditorialRichText(brief, () => null)).toEqual(NOTES);

    const run = [{ text: 'See ' }, { text: 'note one', id: 'n1' }, { text: ' here', em: true }];
    expect(normalizeRun(run)).toEqual(run);
    // Split or marked part way through, it stays where its words begin, once.
    expect(splitRun(run, 8)).toEqual([
      [{ text: 'See ' }, { text: 'note', id: 'n1' }],
      [{ text: ' one' }, { text: ' here', em: true }]
    ]);
    expect(setMark(run, 4, 8, 'strong', true)).toEqual([
      { text: 'See ' },
      { text: 'note', strong: true, id: 'n1' },
      { text: ' one' },
      { text: ' here', em: true }
    ]);
    // Typed over, in part or whole, it is the new words'; deleted, the next words'.
    expect(insertText(run, 4, 5, 'N')[0]).toEqual([{ text: 'See ' }, { text: 'Note one', id: 'n1' }, { text: ' here', em: true }]);
    expect(insertText(run, 4, 12, 'it')[0]).toEqual([{ text: 'See ' }, { text: 'it', id: 'n1' }, { text: ' here', em: true }]);
    expect(insertText(run, 4, 12, '')[0]).toEqual([{ text: 'See ' }, { text: ' here', em: true, id: 'n1' }]);
    // One deleted beside another leaves the other its own.
    const two = [
      { text: 'one ', id: 'n1' },
      { text: 'two', id: 'n2' }
    ];
    expect(insertText(two, 0, 4, '')[0]).toEqual([{ text: 'two', id: 'n2' }]);
    // Its words gone, it is the next words'.
    expect(normalizeRun([{ text: 'See ' }, { text: '', id: 'n1' }, { text: 'here' }])).toEqual([
      { text: 'See ' },
      { text: 'here', id: 'n1' }
    ]);
    expect(convertBlock({ type: 'h2', id: 'plans', spans: [{ text: 'Plans' }] }, 'h3')).toEqual([
      { type: 'h3', id: 'plans', spans: [{ text: 'Plans' }] }
    ]);
    expect(convertBlock({ type: 'h2', id: 'plans', spans: [{ text: 'Plans' }] }, 'p')).toEqual([{ type: 'p', spans: [{ text: 'Plans' }] }]);
  });

  it('is kept by text edited on the page, with the links that go to it', () => {
    const s = site(entry('en_first', NOTES));
    const copy = [
      { tag: 'h2', id: 'notes', children: ['Notes'] },
      {
        tag: 'p',
        children: [
          'Typed. One',
          { tag: 'span', id: 'fnref1', children: [{ tag: 'a', href: '#fn1', children: ['1'] }] },
          ' and ',
          { tag: 'a', href: '/blog/en-first/?x=1#fn2', children: ['two'] }
        ]
      }
    ];
    const slug = s.collections.posts.entries.en_first.slug;
    const at = JSON.parse(JSON.stringify(copy).replace('/blog/en-first/', `/blog/${slug}/`)) as unknown;
    expect(liveBodyFromCopy(at, s, [])).toEqual([
      { type: 'h2', id: 'notes', spans: [{ text: 'Notes' }] },
      {
        type: 'p',
        spans: [
          { text: 'Typed. One' },
          { text: '1', id: 'fnref1', link: { type: 'anchor', target: 'fn1' } },
          { text: ' and ' },
          { text: 'two', link: { type: 'entry', target: 'en_first', anchor: 'fn2', query: '?x=1' } }
        ]
      }
    ]);
  });
});

describe('a place on the website', () => {
  const linked = (anchor: string): RichText => [
    { type: 'p', spans: [{ text: 'There', link: { type: 'entry', target: 'en_first', anchor } }] }
  ];

  it('is where its page has its ID, and nowhere on an index that shows whole posts, whose links go to the post', () => {
    const local: RichText = NOTES.map((b) =>
      JSON.parse(JSON.stringify(b).replaceAll(/"type":"url","target":"[^"#]*#/g, '"type":"anchor","target":"'))
    );
    const s = site(entry('en_first', local), {
      type: 'collection.update',
      collectionId: 'posts',
      archivePreset: { layout: 'full' }
    } as EditOperation);
    const files = [...generateProject(s)].map(([, content]) => String(content));
    expect(files.some((text) => text.includes('<span id={s.id}>'))).toBe(true);
    const route = `/blog/${s.collections.posts.entries.en_first.slug}/`;
    const index = generateArchive(s, 'posts', '/blog/');
    expect(index).toContain(`${route}#fn1`);
    expect(index).not.toMatch(/["']?id["']?:\s*["']fn/);
    expect(index).not.toMatch(/href["']?:\s*["']#fn/);
  });

  it('is checked for a link to it, as a page’s section is', () => {
    const good = site(entry('en_first', NOTES), entry('en_second', linked('fn2')));
    expect(sectionLinkIssues(good).missing).toEqual([]);
    const bad = site(entry('en_first', NOTES), entry('en_second', linked('gone')));
    expect(sectionLinkIssues(bad).missing).toMatchObject([
      { owner: { kind: 'entry', id: 'en_second' }, entryId: 'en_first', fragment: 'gone' }
    ]);
    const said = validateState(bad).filter((d) => d.code === 'LINK_SECTION_MISSING');
    expect(said).toHaveLength(1);
    expect(said[0].message).toContain('#gone');
  });
});
