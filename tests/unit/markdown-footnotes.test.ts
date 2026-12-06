/** Markdown footnotes (#2242): GFM's `[^id]` markers and notes become numbered endnotes, never `^id` reference links. */
import { describe, expect, it } from 'vitest';
import { linkFromTarget } from '@shared/richtext';
import { emptyReport, htmlToRichText } from '../../src/main/posts-import/html';
import { markdownRichText } from '../../src/main/sources/richtext';
import { looksLikeMarkdown, markdownToHtml, pastedMarkdownHtml } from '../../src/shared/markdown-html';

const blocks = (md: string) =>
  htmlToRichText(markdownToHtml(md), { image: () => null, link: (h, t) => linkFromTarget(h, {}, t) }, emptyReport());
/** The endnotes' items, as HTML. */
const items = (html: string) => [...(html.split('<h2>Footnotes</h2>\n<ol>')[1] ?? '').matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => m[1]);

describe('Markdown footnotes', () => {
  it('numbers the markers and lists the notes at the end, a note that is only an address among them', () => {
    const md = 'The kernel docs[^1] say so[^2].\n\n[^1]: See the scheduler chapter.\n[^2]: https://docs.kernel.org/scheduler/index.html';
    const html = markdownToHtml(md);
    expect(html).toContain('<p>The kernel docs[1] say so[2].</p>');
    expect(html).toContain('<h2>Footnotes</h2>');
    expect(items(html)).toEqual([
      'See the scheduler chapter.',
      '<a href="https://docs.kernel.org/scheduler/index.html">https://docs.kernel.org/scheduler/index.html</a>'
    ]);
    expect(html).not.toContain('^');
    expect(html).not.toContain('>^2</a>');
  });

  it('links a note that is only an http address too', () => {
    expect(items(markdownToHtml('A[^a]\n\n[^a]: http://example.com/x  '))).toEqual([
      '<a href="http://example.com/x">http://example.com/x</a>'
    ]);
  });

  it('numbers by first marker, whatever the labels and wherever the notes are defined', () => {
    const html = markdownToHtml('Early[^B], then[^a], again[^b].\n\n[^a]: Second.\n\n> Quoted.\n>\n> [^B]: First, from a quote.');
    expect(html).toContain('<p>Early[1], then[2], again[1].</p>');
    expect(items(html)).toEqual(['First, from a quote.', 'Second.']);
    const listed = markdownToHtml('- one[^x]\n\n  [^x]: In a list.');
    expect(listed).toContain('one[1]');
    expect(items(listed)).toEqual(['In a list.']);
  });

  it('keeps a note of several paragraphs, a list and code as one item', () => {
    const md =
      'Text[^1] and[^2].\n\n[^1]: First *line*\nrun on lazily.\n\n    Second paragraph.\n\n    - a\n    - b\n\n    ```\n    x < 1\n      y\n    ```\n[^2]:\n    Starts below.\n\nAfter the notes.';
    const html = markdownToHtml(md);
    expect(html).toContain('<p>After the notes.</p>\n<h2>Footnotes</h2>');
    expect(items(html)).toEqual([
      'First <em>line</em>\nrun on lazily.<br>Second paragraph.<br>a<br>b<br><code>x &lt; 1</code><br><code>  y</code>',
      'Starts below.'
    ]);
    const list = blocks(md).at(-1)!;
    expect(list.type).toBe('ol');
    expect('items' in list && list.items.length).toBe(2);
  });

  it('keeps the endnotes apart from a list that ends the text', () => {
    const read = blocks('Steps[^a]:\n\n1. one\n2. two\n\n[^a]: Why.');
    expect(read.map((b) => b.type)).toEqual(['p', 'ol', 'h2', 'ol']);
    expect(read[0]).toEqual({ type: 'p', spans: [{ text: 'Steps[1]:' }] });
  });

  it('follows notes that mark notes, a cycle among them', () => {
    const html = markdownToHtml('A[^a] B[^b]\n\n[^a]: Sees[^c] and itself[^a].\n[^b]: Bee.\n[^c]: Back[^a] and[^b].');
    expect(html).toContain('<p>A[1] B[2]</p>');
    expect(items(html)).toEqual(['Sees[3] and itself[1].', 'Bee.', 'Back[1] and[2].']);
  });

  it('leaves a marker with no note as written, and shows no note nothing marks', () => {
    // Written back as words, never as a tag.
    expect(markdownToHtml('A [^<b>] too.')).toBe('<p>A [^&lt;b&gt;] too.</p>');
    expect(markdownToHtml('Pattern [^abc] stays.\n\n[^unused]: https://example.com/never')).toBe('<p>Pattern [^abc] stays.</p>');
    // Never a reference link, however the marker is written.
    expect(markdownToHtml('[words][^1] and [^1][]\n\n[^1]: https://example.com/n')).not.toContain('<a href="https://example.com/n">words');
  });

  it('keeps the first of two notes with one label, and holds the place of an empty one', () => {
    const html = markdownToHtml('A[^a] B[^e] C[^c] D[^m]\n\n[^a]: Kept.\n[^a]: Dropped.\n[^e]:\n[^c]: Third.\n[^m]: <em></em>');
    expect(items(html)).toEqual(['Kept.', '—', 'Third.', '<em></em>—']);
    // The first as written, one in a quote before one outside it.
    expect(items(markdownToHtml('A[^a]\n\n> [^a]: Quoted first.\n\n[^a]: Later.'))).toEqual(['Quoted first.']);
  });

  it('reads no marker or note in code, nor an escaped or linked one', () => {
    const md = 'Code `[^1]`, escaped \\[^1], a [^link](https://example.com/l).\n\n```\n[^1]: not a note\n```\n\n    [^1]: nor this';
    expect(markdownToHtml(md)).toBe(
      '<p>Code <code>[^1]</code>, escaped [^1], a <a href="https://example.com/l">^link</a>.</p>\n<pre>[^1]: not a note</pre>\n<pre>[^1]: nor this</pre>'
    );
  });

  it('never takes a marker from a character a link or picture spells out', () => {
    const html = markdownToHtml('[link](https://example.com/&#3;x&#3;) ![&#3;x&#3;](a.jpg) Claim[^y].\n\n[^x]: Unmarked.\n[^y]: Actual.');
    expect(html).toContain('<a href="https://example.com/x">link</a> <img src="a.jpg" alt="x"> Claim[1].');
    expect(items(html)).toEqual(['Actual.']);
  });

  it('takes no note from a block of code or raw HTML, nor lines after a note’s own block', () => {
    const listed = markdownToHtml('Claim[^a].\n\n- ```\n  [^a]: Inside code.\n  ```\n\n[^a]: Actual note.');
    expect(listed).toContain('<pre>[^a]: Inside code.</pre>');
    expect(items(listed)).toEqual(['Actual note.']);
    expect(markdownToHtml('<pre>\n[^n]: sample text\nKeep this line.\n</pre>')).toBe('<pre>\n[^n]: sample text\nKeep this line.\n</pre>');
    expect(markdownToHtml('Intro.\n\n[^unused]: Note.\n\n    ```\n    sample\n    ```\nBack to the article.')).toBe(
      '<p>Intro.</p>\n<p>Back to the article.</p>'
    );
    expect(markdownToHtml('- Item\n  [^n]: note words\n    [r]: https://example.com\n\n[word][r]')).not.toContain('Item[word]');
  });

  it('ends a list, a quote and a table before a note, which keeps its own lines', () => {
    for (const before of ['- item', '> quoted', '| A |\n|---|\n| 1 |']) {
      const html = markdownToHtml(`${before}\n[^a]: Note | one.\n\n    Two.\n\nSee[^a].`);
      expect(items(html), before).toEqual(['Note | one.<br>Two.']);
      expect(html, before).not.toContain('<pre>');
    }
  });

  it('leaves a note outdented from a numbered item’s words out of its list', () => {
    const html = markdownToHtml('10. Item[^a].\n\n  [^a]: First paragraph.\n\n    Second paragraph.');
    expect(html).toContain('<ol><li>Item[1].</li></ol>');
    expect(items(html)).toEqual(['First paragraph.<br>Second paragraph.']);
  });

  it('stands a raw picture’s alt text in for it, however it is written', () => {
    const md = `A[^a]\n\n[^a]: <img src="a.jpg" alt='one'> <img alt=two src="b.jpg"> <img title='x alt="no"' ALT = "three > 2">`;
    expect(items(markdownToHtml(md))).toEqual(['one two three &gt; 2']);
  });

  it('keeps a long label a footnote’s, never a link’s', () => {
    const id = 'a'.repeat(300);
    const html = markdownToHtml(`Claim[^${id}].\n\n[^${id}]: https://example.com/note`);
    expect(html).toContain('<p>Claim[1].</p>');
    expect(html).not.toContain('>^');
  });

  it('keeps pictures, quoted ">" in tags, hard breaks, tabs and empty code lines inside one item', () => {
    const md =
      'A[^a] B[^b] C[^c] D[^d]\n\n[^a]: before ![the photo](https://example.com/x.jpg) after.\n[^b]: <div title="a > b">word</div>\n[^c]: first  \n    second\n[^d]:\n    ```\n    a\n\n    \tb\n    ```';
    const html = markdownToHtml(md);
    expect(items(html)).toEqual(['before the photo after.', 'word', 'first<br>\nsecond', '<code>a</code><br><br><code>\tb</code>']);
    const list = markdownRichText(md).at(-1)!;
    expect('items' in list && list.items.length).toBe(4);
  });

  it('reads them from a source’s Markdown and from Markdown pasted into the writer', () => {
    const md = 'Claim[^1].\n\n[^1]:\n    The proof.';
    expect(markdownRichText(md).map((b) => b.type)).toEqual(['p', 'h2', 'ol']);
    expect(looksLikeMarkdown(md)).toBe(true);
    expect(looksLikeMarkdown('Claim[^1].\n\n[^1]:\n\n    The proof.')).toBe(true);
    expect(looksLikeMarkdown('Claim[^1].\n\n[^1]:\nNot its text.')).toBe(false);
    expect(pastedMarkdownHtml(md)).toBe('<p>Claim[1].</p>\n<h2>Footnotes</h2>\n<ol><li>The proof.</li></ol>');
  });

  it('reads many markers and notes in reasonable time, within the text’s limit', () => {
    const many =
      Array.from({ length: 5000 }, (_v, k) => `w[^${k}]`).join(' ') +
      '\n\n' +
      Array.from({ length: 5000 }, (_v, k) => `[^${k}]: note ${k}`).join('\n');
    const start = performance.now();
    expect(items(markdownToHtml(many))).toHaveLength(5000);
    markdownToHtml('[^a]: x\n' + '\n'.repeat(100_000) + 'end');
    markdownToHtml('[^'.repeat(100_000));
    expect(markdownToHtml('A   \nB c  d')).toBe('<p>A<br>\nB c  d</p>');
    expect(pastedMarkdownHtml(`# H[^a]\n\n[^a]: s\n\n${'    x  \n'.repeat(30_000)}`)).toContain('<br>x<br>');
    markdownToHtml(`A[^a]\n\n[^a]: ${'<pre>'.repeat(50_000)}`);
    expect(performance.now() - start).toBeLessThan(5000);
  });
});
