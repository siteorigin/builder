/**
 * Import posts (#399): the readers that turn a WordPress export or a Markdown file into an entry's text. Nothing in a
 * file can declare or expand an entity, run a script or embed a frame; a damaged file fails quickly with a reason.
 */
import { describe, expect, it } from 'vitest';
import type { LinkValue } from '@shared/types';
import { linkFromTarget, richTextToPlain } from '@shared/richtext';
import { XmlError, childText, parseXml, textOf } from '../../src/main/posts-import/xml';
import { autop, emptyReport, htmlToPlain, htmlToRichText, type ReadHtmlOptions } from '@shared/html-reader';
import { reportNotes } from '../../src/main/posts-import/notes';
import { markdownToHtml } from '../../src/shared/markdown-html';

const images: string[] = [];
const opts = (extra: Partial<ReadHtmlOptions> = {}): ReadHtmlOptions => ({
  image: ({ src }) => (src.endsWith('.jpg') ? (images.push(src), `m:${src}`) : null),
  link: (href: string, newTab: boolean): LinkValue | null => linkFromTarget(href, {}, newTab),
  ...extra
});

describe('the XML reader', () => {
  it('reads elements, attributes, CDATA and the five entities', () => {
    const doc = parseXml(
      '<?xml version="1.0"?>\n<rss a="1 &amp; 2"><title>Tom &amp; Jerry &#8217;s &#x41; &lt;b&gt; &quot;q&quot; &apos;a&apos;</title><body><![CDATA[<p>Hi & bye &amp;</p>]]><![CDATA[ more]]></body><!-- note --></rss>'
    );
    expect(doc.name).toBe('rss');
    expect(doc.attrs.a).toBe('1 & 2');
    expect(childText(doc, 'title')).toBe('Tom & Jerry ’s A <b> "q" \'a\'');
    // CDATA is literal: a reference in it is the text as written.
    expect(childText(doc, 'body')).toBe('<p>Hi & bye &amp;</p> more');
  });

  it('never reads a document type, so no entity is declared or expanded', () => {
    const laughs = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;">]><rss>&lol2;</rss>`;
    expect(() => parseXml(laughs)).toThrow(/document type/);
    const xxe = `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]><r>&x;</r>`;
    expect(() => parseXml(xxe)).toThrow(XmlError);
    expect(() => parseXml(xxe)).toThrow(/declares a document type/);
    // A name nothing declared stays as written.
    expect(textOf(parseXml('<r>&x; &nbsp;</r>'))).toBe('&x; &nbsp;');
  });

  it('fails with a reason on a damaged file', () => {
    expect(() => parseXml('<rss><channel><item></channel></rss>')).toThrow(/closed by/);
    expect(() => parseXml('<rss><channel>')).toThrow(/never closed/);
    expect(() => parseXml('<rss><title>unfinished')).toThrow(/never closed/);
    expect(() => parseXml('<rss><![CDATA[ no end</rss>')).toThrow(/CDATA section is never closed/);
    expect(() => parseXml('')).toThrow(/no XML document/);
    expect(() => parseXml('<a></a><b></b>')).toThrow(/second document/);
    expect(() => parseXml('<a x=1></a>')).toThrow(/no quotes/);
  });

  it('caps nesting, size and the number of nodes', () => {
    expect(() => parseXml('<a>'.repeat(100) + '</a>'.repeat(100))).toThrow(/nested too deeply/);
    expect(() => parseXml(`<r>${'<i/>'.repeat(50)}</r>`, { maxChars: 1e6, maxDepth: 10, maxNodes: 20 })).toThrow(/more than/);
    // Runs of text count too.
    expect(() => parseXml('<r>x<a/>y</r>', { maxChars: 1e6, maxDepth: 10, maxNodes: 3 })).toThrow(/more than/);
    expect(parseXml('<r>x<a/>y</r>', { maxChars: 1e6, maxDepth: 10, maxNodes: 4 }).children).toHaveLength(3);
    expect(() => parseXml(`<r>${'x'.repeat(200)}</r>`, { maxChars: 100, maxDepth: 10, maxNodes: 20 })).toThrow(/larger/);
  });

  it('reads a long flat file in linear time', () => {
    const big = `<r>${'<item><t>a &amp; b</t><![CDATA[x]]></item>'.repeat(50_000)}</r>`;
    const t0 = performance.now();
    expect(parseXml(big).children.length).toBe(50_000);
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

describe('the HTML reader', () => {
  it('keeps prose: paragraphs, headings, quotes, lists, marks and links', () => {
    const blocks = htmlToRichText(
      '<h1>Big</h1><p>Hello <strong>bold <em>both</em></strong> and <a href="https://example.com/x" target="_blank">a link</a>.</p><h3>Small</h3><blockquote><p>Quoted</p></blockquote><ul><li><em>One</em><li>Two</ul><ol><li><a href="https://example.com/y">First</a></li></ol>',
      opts()
    );
    expect(blocks).toEqual([
      { type: 'h2', spans: [{ text: 'Big' }] },
      {
        type: 'p',
        spans: [
          { text: 'Hello ' },
          { text: 'bold', strong: true },
          { text: ' ' },
          { text: 'both', strong: true, em: true },
          { text: ' and ' },
          { text: 'a link', link: { type: 'url', target: 'https://example.com/x', newTab: true } },
          { text: '.' }
        ]
      },
      { type: 'h3', spans: [{ text: 'Small' }] },
      { type: 'blockquote', spans: [{ text: 'Quoted' }] },
      { type: 'ul', items: [[{ text: 'One', em: true }], [{ text: 'Two' }]] },
      { type: 'ol', items: [[{ text: 'First', link: { type: 'url', target: 'https://example.com/y' } }]] }
    ]);
  });

  it('reads a quote as one block, its paragraphs and attribution on lines of their own (#3644)', () => {
    const quote = (text: string) => [{ type: 'blockquote', spans: [{ text }] }];
    // A block-editor Quote, its citation under the words.
    expect(
      htmlToRichText('<blockquote class="wp-block-quote"><p>A garden is never finished.</p><cite>A gardener</cite></blockquote>', opts())
    ).toEqual(quote('A garden is never finished.\nA gardener'));
    // A Pullquote: a figure with no picture around the same quote.
    expect(
      htmlToRichText(
        '<figure class="wp-block-pullquote"><blockquote><p>A garden is never finished.</p><cite>A gardener</cite></blockquote></figure>',
        opts()
      )
    ).toEqual(quote('A garden is never finished.\nA gardener'));
    // A quote of two paragraphs, and one written in a classic post, paragraphs made by autop.
    expect(htmlToRichText('<blockquote><p>First paragraph of the quote.</p><p>Second paragraph.</p></blockquote>', opts())).toEqual(
      quote('First paragraph of the quote.\nSecond paragraph.')
    );
    expect(htmlToRichText('<blockquote>First paragraph.\n\nSecond paragraph.</blockquote>\n\nAfter.', opts({ autop: true }))).toEqual([
      ...quote('First paragraph.\nSecond paragraph.'),
      { type: 'p', spans: [{ text: 'After.' }] }
    ]);
    // A line break the writer made inside a paragraph stays one, and marks stay on their words.
    expect(
      htmlToRichText('<blockquote><p>One<br>two</p><p><em>Three</em></p><footer>— <cite>Someone</cite></footer></blockquote>', opts())
    ).toEqual([{ type: 'blockquote', spans: [{ text: 'One\ntwo\n' }, { text: 'Three', em: true }, { text: '\n— Someone' }] }]);
    // A Markdown quote of two paragraphs.
    expect(htmlToRichText(markdownToHtml('> First paragraph.\n>\n> Second paragraph.\n\nAfter.'), opts())).toEqual([
      ...quote('First paragraph.\nSecond paragraph.'),
      { type: 'p', spans: [{ text: 'After.' }] }
    ]);
    // Empty paragraphs and a paragraph's closing break add no lines.
    expect(htmlToRichText('<blockquote><p></p><p>One<br></p><p>&nbsp;</p><p><br></p><p> Two </p></blockquote>', opts())).toEqual(
      quote('One\nTwo')
    );
    // A closing break inside a paragraph's marks is the paragraph's own too, and an indent at a line's start stays.
    expect(htmlToRichText('<blockquote><p><em>One<br></em></p><p><em> </em></p><p>&emsp;Two</p></blockquote>', opts())).toEqual([
      { type: 'blockquote', spans: [{ text: 'One', em: true }, { text: '\n\u2003Two' }] }
    ]);
    // Two quotes stay two.
    expect(htmlToRichText('<blockquote><p>One</p></blockquote><blockquote><p>Two</p></blockquote>', opts())).toEqual([
      ...quote('One'),
      ...quote('Two')
    ]);
    // A quote holding more than words keeps its blocks, read as before.
    expect(htmlToRichText('<blockquote><p>Steps:</p><ul><li>One</li></ul><cite>A gardener</cite></blockquote>', opts())).toEqual([
      ...quote('Steps:'),
      { type: 'ul', items: [[{ text: 'One' }]] },
      ...quote('A gardener')
    ]);
    // So does one with a picture, inside a link.
    expect(
      htmlToRichText('<blockquote><p>Words</p><p><a href="https://example.com/"><img src="b.jpg" alt=""></a></p></blockquote>', opts())
    ).toEqual([...quote('Words'), { type: 'image', assetId: 'm:b.jpg', alt: '' }]);
  });

  it('drops scripts, styles, frames, form controls and event handlers, and counts them', () => {
    const report = emptyReport();
    const blocks = htmlToRichText(
      '<p onload="steal()">Safe</p><script>alert(1)</script><style>p{}</style><iframe src="https://evil.example/x"></iframe><form><input name=a>Pay</form><object data="https://x/y.swf"><p>no</p></object><p><a href="javascript:alert(1)">click</a></p><svg><script>x</script></svg>',
      opts(),
      report
    );
    // A form's own words stay (#5561): only its field is left out.
    expect(blocks).toEqual([
      { type: 'p', spans: [{ text: 'Safe' }] },
      { type: 'p', spans: [{ text: 'Pay' }] },
      { type: 'p', spans: [{ text: 'click' }] }
    ]);
    expect(report).toMatchObject({ scripts: 2, forms: 1, drawings: 1, droppedLinks: 1 });
    expect(report.embeds.sort()).toEqual(['https://evil.example/x', 'https://x/y.swf']);
  });

  it('ends what it leaves out where a browser ends it, never inside a template or a drawing’s own text (#5561)', () => {
    const plain = (html: string) => htmlToPlain(html, {});
    // A page's head breaking out of a drawing ends it, and is then nothing, as a browser ignores it.
    expect(plain('<svg><head></svg><p>Article</p>')).toBe('Article');
    // A template's content, inside what is left out, ends nothing.
    expect(plain('<button><template><button>Preview</button></template>Submit</button><p>Article</p>')).toBe('Article');
    expect(plain('<div><button><template></div><p>Draft copy</p></template>Submit</button><p>Article</p></div>')).toBe('Article');
    expect(plain('<div><template></div>X</template>Y</div>')).toBe('Y');
    // A drawing's CDATA is its text, whatever markup it seems to hold.
    expect(plain('<svg><text><![CDATA[> <p>Drawing label</p>]]></text></svg><p>Article</p>')).toBe('Article');
    // Only a drawing's own CDATA is read whole, and a drawing's own `<template>` is no template.
    expect(plain('<svg><foreignObject><div><![CDATA[> </div></foreignObject></svg><p>Article</p>')).toBe('Article');
    expect(plain('<svg><template><p>Article</p></template></svg>')).toBe('Article');
    // A drawing inside a page's markup inside a drawing has CDATA of its own, a template there is a page's, and a page's
    // element breaking out of the inner drawing stays in the outer one; one in a button stays the button's.
    expect(
      plain('<svg><foreignObject><svg><![CDATA[> </foreignObject></svg><p>Decoy</p>]]></svg></foreignObject></svg><p>Article</p>')
    ).toBe('Article');
    expect(plain('<div><svg><foreignObject><template></div><p>Draft</p></template></foreignObject></svg><p>Article</p></div>')).toBe(
      'Article'
    );
    expect(plain('<svg><foreignObject><svg><p>in</p></svg></foreignObject></svg><p>Article</p>')).toBe('Article');
    expect(plain('<button><svg><path></svg><p>label</p></button><p>Article</p>')).toBe('Article');
    // A drawing's own button ends no button, and CDATA right inside a foreign object is the drawing's.
    expect(plain('<button><svg><template><button/>Label</template></svg></button><p>Article</p>')).toBe('Article');
    expect(plain('<svg><foreignObject><![CDATA[></svg>Draft]]></foreignObject></svg><p>Article</p>')).toBe('Article');
    // A table's end tag ends a cell around a drawing's page markup; a page's element breaking out of a drawing in a
    // template leaves its CDATA the page's.
    expect(plain('<table><tr><td><svg><foreignObject><span></td></tr></table><p>Keep</p>')).toBe('Keep');
    expect(plain('<template><svg><p><title><![CDATA[></title></template><p>Keep</p>')).toBe('Keep');
    expect(plain('<template><svg></p><![CDATA[></template><p>Keep</p>')).toBe('Keep');
    expect(plain('<button><template><svg></p><![CDATA[></template></button><p>Keep</p>')).toBe('Keep');
    expect(plain('<template><svg><foreignObject><svg><p></template><p>Keep</p>')).toBe('Keep');
    // A drawing's style is markup, not text; a page's element inside a drawing never closes at once; a template there
    // keeps even the drawing's end tag in it; a head left open ends at the body; a title's text is text.
    expect(plain('<svg><style></svg><p>Keep</p><style></style>')).toBe('Keep');
    expect(plain('<svg><foreignObject><div/><![CDATA[></div></foreignObject></svg><p>Keep</p>')).toBe('Keep');
    expect(plain('<svg><foreignObject><template></svg>Draft</template></foreignObject></svg><p>Keep</p>')).toBe('Keep');
    expect(plain('<head><meta charset="utf-8"><body><p>Keep</p>')).toBe('Keep');
    expect(plain('<template><title><svg><template></p></template><style></title></template><p>Keep</p>')).toBe('Keep');
    // However long a tag's name, none of it is read as an attribute, and only its ASCII letters are folded; a
    // non-breaking space is part of it.
    expect(plain('<button\u00a0>Keep</button\u00a0>')).toBe('Keep');
    const long = `x-${'_'.repeat(62)}hidden`;
    expect(htmlToPlain(`<${long}>Article</${long}>`, {})).toBe('Article');
    expect(plain('<lin\u212a>Shown</lin\u212a>')).toBe('Shown');
    // Many templates inside a drawing are read in about the time their length takes.
    const started = performance.now();
    expect(plain(`<svg>${'<template>'.repeat(500)}${'<g/>'.repeat(5000)}</svg><p>ok</p>`)).toBe('ok');
    expect(performance.now() - started).toBeLessThan(1000);
    // A tag's name runs to a space, a slash or its end: a custom element is no text area.
    expect(plain('<div><textarea_shell-widget>Shown</textarea_shell-widget></div>')).toBe('Shown');
    // A page's body breaking out of a drawing is nothing, as its head is.
    expect(plain('<svg><body></svg><p>Article</p>')).toBe('Article');
    // A menu ends at a field.
    expect(plain('<p><select><option>A<keygen>B</p>')).toBe('B');
    // Table parts with no table around them stay where they are.
    expect(plain('<p>Article</p><tr><tbody>')).toBe('Article');
    expect(plain('<p>Article</p><tbody><table>')).toBe('Article');
    // A menu ends at a table's part only in a table.
    expect(plain('<p>Before<select><option>A<td>B</select>After</p>')).toBe('BeforeAfter');
  });

  it('reads a table’s parts where a browser puts them (#5561)', () => {
    const plain = (html: string) => richTextToPlain(htmlToRichText(html, opts()));
    // A section ends the row and section open before it.
    expect(plain('<table><thead><tr><th>A</th><tbody><tr><td>B</td></tr></table>')).toBe('A\nB');
    // A table started straight in a table ends the one open.
    expect(plain('<table><table><tr><td>Hours</td></tr></table></table>')).toBe('Hours');
    // What is written straight into a table, a non-breaking space with it, is shown before it, and a cell after it is
    // the table's again.
    expect(plain('<table><span>First</span>&nbsp;<span>Second</span><tr><td>Cell</td></tr></table>')).toBe('First Second\n\nCell');
    expect(plain('<table><tr><div>Above<td>Cell</td></tr></table>')).toBe('Above\n\nCell');
    // Parts written with no table around them are read where they are.
    expect(plain('<tbody><tbody><tr><td>x</td></tr>')).toBe('x');
    expect(plain('<tr><td>a</td></tr><tr><td>b</td></tr>')).toBe('ab');
    // A table within a cell stays in it.
    expect(plain('<table><tr><td>a<table><tr><td>in</td></tr></table>b</td></tr></table>')).toBe('a\nin\nb');
  });

  it('keeps a form’s words as a block of their own, and counts each control it leaves out, never a hidden field (#5561)', () => {
    expect(richTextToPlain(htmlToRichText('<form>Hours</form>After', opts()))).toBe('Hours\n\nAfter');
    const report = emptyReport();
    htmlToRichText(
      '<form><input name="q"><input type="hidden" name="t"><textarea>x</textarea><select><option>a</select><button>Go</button></form>',
      opts(),
      report
    );
    expect(report.forms).toBe(4);
    expect(reportNotes(report)).toContain('Left out 4 form fields and buttons.');
  });

  it("keeps a block of code's language from the class a highlighter reads, the code's before the block's (#2236)", () => {
    expect(
      htmlToRichText(
        '<pre class="wp-block-code"><code lang="bash" class="language-bash">ls\n-la</code></pre><pre class="lang-js">x()</pre><pre class="language-a&quot;b">y</pre>',
        opts()
      )
    ).toEqual([
      { type: 'pre', spans: [{ text: 'ls\n-la' }], lang: 'bash' },
      { type: 'pre', spans: [{ text: 'x()' }], lang: 'js' },
      { type: 'pre', spans: [{ text: 'y' }] }
    ]);
  });

  it('reads an unclosed script to the end without reading what follows as markup', () => {
    expect(htmlToRichText('<p>Before</p><script>document.write("<p>after</p>")', opts())).toEqual([
      { type: 'p', spans: [{ text: 'Before' }] }
    ]);
    // An end tag never finished is no end: the rest is still the script's.
    expect(htmlToRichText('<p>Before</p><script>x("<p>after</p>")</script', opts())).toEqual([{ type: 'p', spans: [{ text: 'Before' }] }]);
  });

  it('turns pictures into the import’s keys, with captions', () => {
    // A picture not found leaves the words around it in one paragraph.
    expect(htmlToRichText('<p>Before <img src="gone.png"> after</p>', opts())).toEqual([{ type: 'p', spans: [{ text: 'Before after' }] }]);
    const blocks = htmlToRichText(
      '<p>Text <img src="a.jpg" alt="A cat"> more</p><figure class="wp-block-image"><img src="b.jpg" alt=""><figcaption>The <em>barn</em></figcaption></figure><img src="remote.png">',
      opts()
    );
    expect(blocks).toEqual([
      { type: 'p', spans: [{ text: 'Text' }] },
      { type: 'image', assetId: 'm:a.jpg', alt: 'A cat' },
      { type: 'p', spans: [{ text: 'more' }] },
      { type: 'image', assetId: 'm:b.jpg', alt: '', caption: 'The barn' }
    ]);
  });

  it('keeps each picture’s own caption in a block-editor gallery of figures (#2230)', () => {
    const figure = (src: string, alt: string, caption: string) =>
      `<!-- wp:image --><figure class="wp-block-image"><a href="/${src}"><img src="${src}" alt="${alt}"/></a>${caption ? `<figcaption class="wp-element-caption">${caption}</figcaption>` : ''}</figure><!-- /wp:image -->`;
    const gallery = `<figure class="wp-block-gallery has-nested-images">${figure('a.jpg', 'A', 'First <em>one</em>')}${figure('b.jpg', 'B', '')}${figure('c.jpg', 'C', 'Third')}<figcaption class="blocks-gallery-caption">The whole gallery</figcaption></figure>`;
    expect(htmlToRichText(gallery, opts())).toEqual([
      { type: 'image', assetId: 'm:a.jpg', alt: 'A', caption: 'First one' },
      { type: 'image', assetId: 'm:b.jpg', alt: 'B' },
      { type: 'image', assetId: 'm:c.jpg', alt: 'C', caption: 'Third' }
    ]);
    // A picture beside them with no figure of its own takes none, and they keep theirs.
    expect(
      htmlToRichText(
        `<figure class="wp-block-gallery">${figure('a.jpg', 'A', 'First')}<img src="d.jpg" alt="D">${figure('c.jpg', 'C', 'Third')}</figure>`,
        opts()
      )
    ).toEqual([
      { type: 'image', assetId: 'm:a.jpg', alt: 'A', caption: 'First' },
      { type: 'image', assetId: 'm:d.jpg', alt: 'D' },
      { type: 'image', assetId: 'm:c.jpg', alt: 'C', caption: 'Third' }
    ]);
    // Pictures sharing one figure share no caption.
    expect(
      htmlToRichText('<figure><img src="a.jpg" alt="A"><img src="b.jpg" alt="B"><figcaption>Both</figcaption></figure>', opts())
    ).toEqual([
      { type: 'image', assetId: 'm:a.jpg', alt: 'A' },
      { type: 'image', assetId: 'm:b.jpg', alt: 'B' }
    ]);
  });

  it('keeps an embedded video as a link to it', () => {
    const report = emptyReport();
    const blocks = htmlToRichText(
      '<!-- wp:embed --><figure class="wp-block-embed is-type-video"><div class="wp-block-embed__wrapper">\nhttps://www.youtube.com/watch?v=abc\n</div></figure><!-- /wp:embed -->',
      opts(),
      report
    );
    expect(blocks).toEqual([
      {
        type: 'p',
        spans: [{ text: 'https://www.youtube.com/watch?v=abc', link: { type: 'url', target: 'https://www.youtube.com/watch?v=abc' } }]
      }
    ]);
    expect(report.embedLinks).toBe(1);
  });

  it('keeps an embed with a caption as a link, its caption after it (#3643)', () => {
    const report = emptyReport();
    const url = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';
    const link = { type: 'url', target: url };
    const html = `<figure class="wp-block-embed is-type-video is-provider-youtube wp-block-embed-youtube"><div class="wp-block-embed__wrapper">\n${url}\n</div><figcaption class="wp-element-caption">A short <a href="https://example.com/film">film</a></figcaption></figure>`;
    expect(htmlToRichText(html, opts(), report)).toEqual([
      { type: 'p', spans: [{ text: url, link }] },
      { type: 'p', spans: [{ text: 'A short ' }, { text: 'film', link: { type: 'url', target: 'https://example.com/film' } }] }
    ]);
    expect(report.embedLinks).toBe(1);
    // An embed with no wrapper of its own reads its address from the figure's text, without the caption's.
    expect(htmlToRichText(`<figure class="wp-block-embed">${url}<figcaption>A short film</figcaption></figure>`, opts())).toEqual([
      { type: 'p', spans: [{ text: url, link }] },
      { type: 'p', spans: [{ text: 'A short film' }] }
    ]);
    // The address is the wrapper's, whatever else the figure says; each of its own captions follows in order.
    expect(
      htmlToRichText(
        `<figure class="wp-block-embed">Watch: <div class="wp-block-embed__wrapper">${url}</div><figcaption>One</figcaption><figcaption>Two</figcaption></figure>`,
        opts()
      )
    ).toEqual([
      { type: 'p', spans: [{ text: url, link }] },
      { type: 'p', spans: [{ text: 'One' }] },
      { type: 'p', spans: [{ text: 'Two' }] }
    ]);
    // A wrapper holding no address leaves the figure's own text to give it.
    expect(
      htmlToRichText(`<figure class="wp-block-embed"><div class="wp-block-embed__wrapper"><iframe></iframe></div>${url}</figure>`, opts())
    ).toEqual([{ type: 'p', spans: [{ text: url, link }] }]);
    // A figure inside the caption keeps its caption to itself: the outer one reads it once.
    const inner = 'https://www.youtube.com/watch?v=inner';
    expect(
      htmlToRichText(
        `<figure class="wp-block-embed">${url}<figcaption>Outer <figure class="wp-block-embed"><div class="wp-block-embed__wrapper">${inner}</div><figcaption>Inner</figcaption></figure></figcaption></figure>`,
        opts()
      )
    ).toEqual([
      { type: 'p', spans: [{ text: url, link }] },
      { type: 'p', spans: [{ text: 'Outer\n' }, { text: inner, link: { type: 'url', target: inner } }, { text: '\nInner' }] }
    ]);
    // A framed embed's caption is kept too; an empty caption adds nothing.
    expect(
      htmlToRichText(
        `<figure><iframe src="https://player.vimeo.com/video/1"></iframe><figcaption>Clip</figcaption></figure><figure><iframe src="https://player.vimeo.com/video/2"></iframe><figcaption> </figcaption></figure>`,
        opts()
      )
    ).toEqual([
      {
        type: 'p',
        spans: [{ text: 'https://player.vimeo.com/video/1', link: { type: 'url', target: 'https://player.vimeo.com/video/1' } }]
      },
      { type: 'p', spans: [{ text: 'Clip' }] },
      {
        type: 'p',
        spans: [{ text: 'https://player.vimeo.com/video/2', link: { type: 'url', target: 'https://player.vimeo.com/video/2' } }]
      }
    ]);
  });

  it('reads WordPress classic paragraphs and shortcodes', () => {
    const report = emptyReport();
    const html =
      'First line\nsecond line\n\nNext <strong>para</strong>.\n\n[caption id="attachment_7" width="300"]<img src="c.jpg" alt="Cake"> A cake[/caption]\n\n[gallery ids="1,2"]\n\n[sic] stays\n\n<ul>\n<li>Item</li>\n</ul>';
    expect(htmlToRichText(html, opts({ autop: true, shortcodes: true }), report)).toEqual([
      { type: 'p', spans: [{ text: 'First line\nsecond line' }] },
      { type: 'p', spans: [{ text: 'Next ' }, { text: 'para', strong: true }, { text: '.' }] },
      { type: 'image', assetId: 'm:c.jpg', alt: 'Cake', caption: 'A cake' },
      { type: 'p', spans: [{ text: '[sic] stays' }] },
      { type: 'ul', items: [[{ text: 'Item' }]] }
    ]);
    expect(report.shortcodes).toEqual(['gallery']);
  });

  it('keeps tables, code, blocks of code, rules and lists inside lists (#1880)', () => {
    const report = emptyReport();
    const html =
      '<table><tr><th>Day</th><th>Hours</th></tr><tr><td>Mon</td><td><a href="https://example.com/">9-5</a></td></tr></table>' +
      '<pre>a  b\n\tc</pre><hr><p>Run <code>npm  ci</code> first.</p>' +
      '<ul><li>One<ol><li>Step</li><li>Next</li></ol></li><li>Two</li></ul>';
    expect(htmlToRichText(html, opts(), report)).toEqual([
      {
        type: 'table',
        head: true,
        rows: [
          [[{ text: 'Day' }], [{ text: 'Hours' }]],
          [[{ text: 'Mon' }], [{ text: '9-5', link: { type: 'url', target: 'https://example.com/' } }]]
        ]
      },
      { type: 'pre', spans: [{ text: 'a  b\n\tc' }] },
      { type: 'hr' },
      { type: 'p', spans: [{ text: 'Run ' }, { text: 'npm ci', code: true }, { text: ' first.' }] },
      { type: 'ul', items: [[{ text: 'One' }]] },
      { type: 'ol', depth: 1, items: [[{ text: 'Step' }], [{ text: 'Next' }]] },
      { type: 'ul', items: [[{ text: 'Two' }]] }
    ]);
    expect(reportNotes(report)).toEqual([]);
  });

  it('finds captions and preformatted text wherever the post’s letters change length in lower case', () => {
    expect(htmlToRichText('İstanbul\n\n[caption]<img src="c.jpg" alt="C"> Cap[/caption]', opts({ autop: true, shortcodes: true }))).toEqual(
      [
        { type: 'p', spans: [{ text: 'İstanbul' }] },
        { type: 'image', assetId: 'm:c.jpg', alt: 'C', caption: 'Cap' }
      ]
    );
    expect(autop('İ <prefix>x</prefix>\n\n<pre>a  b\nc</pre>')).toContain('<pre>a  b\nc</pre>');
  });

  it('wpautop leaves block markup and preformatted text alone', () => {
    expect(autop('<h2>Title</h2>\nText')).toBe('<h2>Title</h2>\n<p>Text</p>\n');
    expect(autop('Intro\n\n<pre>a  b\nc</pre>')).toContain('<pre>a  b\nc</pre>');
  });

  it('reads hostile text in one pass: unclosed shortcodes, tags, captions and preformatted text', () => {
    const t0 = performance.now();
    htmlToRichText('[foo a="b" c="d'.repeat(20_000), opts({ autop: true, shortcodes: true }));
    htmlToRichText('<'.repeat(200_000) + '<p><div'.repeat(20_000), opts({ autop: true, shortcodes: true }));
    htmlToRichText('[caption]x'.repeat(20_000) + '<pre>x'.repeat(20_000), opts({ autop: true, shortcodes: true }));
    htmlToRichText('[embed '.repeat(40_000), opts({ autop: true, shortcodes: true }));
    expect(performance.now() - t0).toBeLessThan(3000);
  });

  it('reads plain text and entities', () => {
    expect(htmlToPlain('<p>Fish &amp; chips&nbsp;&mdash; <b>fresh</b></p><p>Daily</p>')).toBe('Fish & chips — fresh Daily');
  });
});

describe('formatting post text has no form for (#1506)', () => {
  const read = (html: string, extra: Partial<ReadHtmlOptions> = {}) => {
    const report = emptyReport();
    const blocks = htmlToRichText(html, opts(extra), report);
    return {
      text: blocks.map((b) => ('spans' in b ? b.spans.map((s) => s.text).join('') : '')),
      report,
      notes: reportNotes(report),
      blocks
    };
  };

  it('keeps superscript and subscript digits apart from the text before them', () => {
    expect(
      read('<p>1.2 × 10<sup>6</sup> cells, m<sup>2</sup>, CO<sub>2</sub>, H<sub>2</sub>O, October<sup>1</sup> and x<sup>n+1</sup>.</p>')
        .text
    ).toEqual(['1.2 × 10⁶ cells, m², CO₂, H₂O, October¹ and xⁿ⁺¹.']);
    // No character of its own: a mark keeps the digits apart; letters alone (an ordinal) read as they are.
    expect(read('<p>10<sup>-1.5</sup>2, x<sub>i,2</sub>, x<sup>٦</sup>7, the 19<sup>th</sup> century and <sup>[1]</sup></p>').text).toEqual(
      ['10^(-1.5)2, x_(i,2), x^(٦)7, the 19th century and ^([1])']
    );
    // One inside another is bracketed (never 10²³); one with nothing to show is no superscript at all.
    const nested = read(
      '<p>10<sup>2<sup>3</sup></sup>, e<sup>x<sub>2</sub></sup> and <strong>m<sup>2</sup></strong> and a<sup> </sup>b</p>'
    );
    expect(nested.text).toEqual(['10^(2³), e^(x₂) and m² and a b']);
    expect(nested.blocks[0]).toMatchObject({ spans: expect.arrayContaining([{ text: 'm²', strong: true }]) });
    expect(nested.report.raised).toBe(5);
    expect(read('<p>10<sup>2<b><sup>3</sup></b></sup></p>').text).toEqual(['10^(2³)']);
  });

  it('writes superscripts and subscripts on the line in a picture’s caption', () => {
    const { blocks, notes } = read(
      '<figure><img src="c.jpg" alt="Gas"><figcaption>CO<sub>2</sub> at 10<sup>-1.5</sup>2 and 10<sup>2<sup>3</sup></sup>, <del>old</del></figcaption></figure>',
      { autop: true }
    );
    expect(blocks).toEqual([{ type: 'image', assetId: 'm:c.jpg', alt: 'Gas', caption: 'CO₂ at 10^(-1.5)2 and 10^(2³), old' }]);
    expect(notes).toEqual([
      '4 superscripts and subscripts became ordinary text on the line.',
      'Kept a struck-through passage as ordinary text, no longer struck through.'
    ]);
    // Pictures that share a caption show none: nothing of it is said to be kept.
    expect(
      read('<figure><img src="a.jpg" alt="A"><img src="b.jpg" alt="B"><figcaption>10<sup>6</sup></figcaption></figure>').notes
    ).toEqual([]);
  });

  it('keeps a superscript’s link, as a footnote marker has', () => {
    expect(read('<p>October<sup><a href="https://example.com/#fn1">1</a></sup></p>').blocks).toEqual([
      { type: 'p', spans: [{ text: 'October' }, { text: '¹', link: { type: 'url', target: 'https://example.com/#fn1' } }] }
    ]);
    expect(read('<p>October<sup><a href="https://example.com/#fn1">1</a></sup></p>').notes).toEqual([
      'A superscript or subscript became ordinary text on the line.'
    ]);
    expect(read('<p>October<a href="https://example.com/#fn1"><sup>1</sup></a></p>').blocks).toEqual([
      { type: 'p', spans: [{ text: 'October' }, { text: '¹', link: { type: 'url', target: 'https://example.com/#fn1' } }] }
    ]);
  });

  it('says in the review what became ordinary text: superscripts and subscripts, struck text', () => {
    const { text, notes } = read(
      '<p>Text with <u>underline</u>, <s>strike</s>, H<sub>2</sub>O and m<sup>2</sup>, and <mark>highlight</mark>.</p>\n<!-- wp:code -->\n<pre class="wp-block-code"><code>model &lt;- lmer(yield ~ treatment + (1|block), data = trials)</code></pre>\n<!-- /wp:code -->',
      { autop: true }
    );
    expect(text).toEqual([
      'Text with underline, strike, H₂O and m², and highlight.',
      'model <- lmer(yield ~ treatment + (1|block), data = trials)'
    ]);
    // The block of code stays one (#1880): nothing of it is said.
    expect(notes).toEqual([
      '2 superscripts and subscripts became ordinary text on the line.',
      'Kept a struck-through passage as ordinary text, no longer struck through.'
    ]);
    expect(read('<p><del>12%</del> 21%, <strike>a</strike> and <s></s></p><pre>a</pre><pre>b</pre><p><sup> </sup></p>').notes).toEqual([
      'Kept 2 struck-through passages as ordinary text, no longer struck through.'
    ]);
    expect(read('<p>Plain <strong>bold</strong> text.</p>').notes).toEqual([]);
    // Preformatted text in a table cell keeps its lines in the cell.
    const cell = read('<table><tr><td><pre>a\nb</pre></td></tr></table>', { autop: true });
    expect(cell.blocks).toEqual([{ type: 'table', rows: [[[{ text: 'a\nb' }]]] }]);
    expect(cell.notes).toEqual([]);
  });

  it('reads Markdown strikethrough and task lists', () => {
    const md = (s: string) => read(markdownToHtml(s));
    const struck = md('A correction: ~~12%~~ 21%, `~~kept~~`, ~~ spaced ~~, ~~~three~~~ and ~~a ~ b~~.');
    expect(struck.text).toEqual(['A correction: 12% 21%, ~~kept~~, ~~ spaced ~~, ~~~three~~~ and a ~ b.']);
    expect(struck.report.struck).toBe(2);
    // A strike across bold or italic is no strike: its marks stay as written, and no words are lost.
    expect(md('**a ~~b** c~~ and ~~d *e~~ f*').blocks).toEqual([
      { type: 'p', spans: [{ text: 'a ~~b', strong: true }, { text: ' c~~ and ~~d ' }, { text: 'e~~ f', em: true }] }
    ]);
    // The `~~` of a strike left as written can still close the next one.
    expect(md('**a ~~b ~ c** then:~~remove A~~; keep B:~~remove C~~.').report.struck).toBe(2);
    expect(md('**a ~~b ~ c** then:~~remove A~~; keep B:~~remove C~~.').text).toEqual(['a ~~b ~ c then:remove A; keep B:remove C.']);
    expect(md('~~**bold** gone~~').notes).toEqual(['Kept a struck-through passage as ordinary text, no longer struck through.']);
    const tasks = md('- [ ] task\n- [x] done\n- [X] **also**\n- [ ] ---');
    expect(tasks.blocks).toEqual([
      { type: 'check', items: [[{ text: 'task' }], [{ text: 'done' }], [{ text: 'also', strong: true }], [{ text: '---' }]] }
    ]);
    expect(tasks.notes).toEqual(['Left out the tick of 2 done tasks: a check list shows every item alike.']);
    expect(md('- [ ] a\n- [ ] b').notes).toEqual([]);
    // A list with only some task items, or tasks inside a list (a list of its own in the item), keep their markers as written.
    expect(md('- [ ] task\n- plain').blocks).toEqual([{ type: 'ul', items: [[{ text: '[ ] task' }], [{ text: 'plain' }]] }]);
    expect(md('- outer\n  - [x] inner').blocks).toEqual([
      { type: 'ul', items: [[{ text: 'outer' }]] },
      { type: 'ul', depth: 1, items: [[{ text: '[x] inner' }]] }
    ]);
    expect(md('> - [ ] quoted').blocks).toEqual([{ type: 'check', items: [[{ text: 'quoted' }]] }]);
    expect(md('- outer\n\n  > - [x] nested').blocks).toEqual([
      { type: 'ul', items: [[{ text: 'outer' }]] },
      { type: 'ul', depth: 1, items: [[{ text: '[x] nested' }]] }
    ]);
    // A marker is read from what was written: a reference named x is no task's tick, and an escaped bracket no marker.
    expect(md('- [x] done\n- [ ] [x]\n\n[x]: https://example.com/x').blocks).toEqual([
      { type: 'check', items: [[{ text: 'done' }], [{ text: 'x', link: { type: 'url', target: 'https://example.com/x' } }]] }
    ]);
    expect(md('- \\[x] literal').blocks).toEqual([{ type: 'ul', items: [[{ text: '[x] literal' }]] }]);
    expect(md('- [x]\n  done').blocks).toEqual([{ type: 'check', items: [[{ text: 'done' }]] }]);
    // GitHub's own task list markup is a form's checkboxes, not this reader's check list.
    expect(read('<ul class="contains-task-list"><li><input type="checkbox" checked>Done</li></ul>').blocks).toEqual([
      { type: 'ul', items: [[{ text: 'Done' }]] }
    ]);
    // A fenced block of code stays one, its lines and spaces as written, and a fence inside a longer fence is its text (#1880).
    expect(md('```\nx\n```').notes).toEqual([]);
    expect(md('````js\n  ```\n  y\n````').blocks).toEqual([{ type: 'pre', spans: [{ text: '  ```\n  y' }], lang: 'js' }]);
    // The fence's language (its info string's first word), and a class a highlighter reads in HTML, stay with the block.
    expect(md('~~~c++ title="x"\nint a;\n~~~').blocks).toEqual([{ type: 'pre', spans: [{ text: 'int a;' }], lang: 'c++' }]);
    expect(md('```{bad}\nx\n```').blocks).toEqual([{ type: 'pre', spans: [{ text: 'x' }] }]);
    expect(md('| A | B |\n|---|---|\n| `a\\|b` | [x](https://example.com/) \\| y |').blocks).toEqual([
      {
        type: 'table',
        head: true,
        rows: [
          [[{ text: 'A' }], [{ text: 'B' }]],
          [[{ text: 'a|b', code: true }], [{ text: 'x', link: { type: 'url', target: 'https://example.com/' } }, { text: ' | y' }]]
        ]
      }
    ]);
    // Nested items keep their depth, and a fenced block keeps its tabs and what a reference definition looks like in it.
    expect(md('- A\n  - B\n    - C').blocks).toEqual([
      { type: 'ul', items: [[{ text: 'A' }]] },
      { type: 'ul', depth: 1, items: [[{ text: 'B' }]] },
      { type: 'ul', depth: 2, items: [[{ text: 'C' }]] }
    ]);
    expect(md('```\n\tif (a)\n```js\n[example]: /target\n```').blocks).toEqual([
      { type: 'pre', spans: [{ text: '\tif (a)\n```js\n[example]: /target' }] }
    ]);
    expect(md('9. A\n10. B\n\n       - C').blocks).toEqual([
      { type: 'ol', items: [[{ text: 'A' }], [{ text: 'B' }]] },
      { type: 'ul', depth: 1, items: [[{ text: 'C' }]] }
    ]);
    // A table larger than a post's table can be keeps its words, a row a paragraph, and the review says so.
    const big = read(`<table><tr>${Array.from({ length: 31 }, (_, i) => `<td>c${i}</td>`).join('')}</tr></table>`);
    expect(big.blocks).toEqual([{ type: 'p', spans: [{ text: Array.from({ length: 31 }, (_, i) => `c${i}`).join(' · ') }] }]);
    expect(big.notes).toEqual(['A table too large for a post’s table became plain lines of text.']);
    expect(md('Above\n\n---\n\nBelow').blocks).toEqual([
      { type: 'p', spans: [{ text: 'Above' }] },
      { type: 'hr' },
      { type: 'p', spans: [{ text: 'Below' }] }
    ]);
  });
});

describe('pictures in an HTML table (#5300)', () => {
  const opts: ReadHtmlOptions = { image: (img) => img.src, link: () => null };
  const read = (html: string, o: Partial<ReadHtmlOptions> = {}) => {
    const report = emptyReport();
    return { text: htmlToRichText(html, { ...opts, ...o }, report), report };
  };
  const cells = (b: unknown) =>
    (b as { rows: Array<Array<Array<{ text: string }>>> }).rows.map((r) => r.map((c) => c.map((s) => s.text).join('')));
  const shape = (text: ReturnType<typeof htmlToRichText>) =>
    text.map((b) => (b.type === 'image' ? `[${b.assetId}]` : b.type === 'table' ? cells(b) : b.type));

  it('keeps the words of a line as they were with the picture between them', () => {
    const { text } = read(
      '<table><tr><td>Ann<img src="a"><br>Bob</td><td>Ann<br><img src="b"><br>Bob</td><td><b>Bob</b><img src="c"><br>Cat</td>' +
        '<td>Open<img src="d">Closed</td><td>Ann<b><img src="e"><br>Bob</b></td><td><b><img src="f"><br></b><br>Bob</td></tr></table>'
    );
    expect(shape(text)).toEqual([
      [['Ann\nBob', 'Ann\nBob', 'Bob\nCat', 'Open\nClosed', 'Ann\nBob', '\nBob']],
      '[a]',
      '[b]',
      '[c]',
      '[d]',
      '[e]',
      '[f]'
    ]);
  });

  it('puts a caption’s picture before its table, and a list’s tables’ pictures after the list, its items whole', () => {
    expect(shape(read('<table><caption><img src="cap">Hours</caption><tr><td>Mon<img src="cell"></td></tr></table>').text)).toEqual([
      '[cap]',
      'p',
      [['Mon']],
      '[cell]'
    ]);
    const { text } = read(
      '<ol><li><table><tr><td><img src="mix">Mix</td></tr></table> well</li><li>Bake<img src="bake">slowly</li></ol>' +
        '<ul><li><table><tr><td><img src="ul">Tip</td></tr></table> one</li></ul><p>Done</p>'
    );
    // Each list's pictures after it, in their order, every item's words whole.
    expect(shape(text)).toEqual(['ol', '[mix]', '[bake]', 'ul', '[ul]', 'p']);
    const items = (b: unknown) => (b as { items: Array<Array<{ text: string }>> }).items.map((i) => i.map((s) => s.text).join(''));
    expect(items(text[0])).toEqual(['Mix well', 'Bake\nslowly']);
    expect(items(text[3])).toEqual(['Tip one']);
    // A break after a table in an item is the item's own.
    expect(items(read('<ol><li>Start<table><tr><td>Step<img src="t"></td></tr></table><br>Done</li></ol>').text[0])).toEqual([
      'Start Step\nDone'
    ]);
  });

  it('reads a cell of very many spans with a picture among them', () => {
    const many = '<b>A</b>B'.repeat(32500);
    const { text } = read(`<table><tr><td>${many}<img src="p">${many}</td></tr></table>`);
    expect(shape(text).slice(1)).toEqual(['[p]']);
  });

  it('says how many it moved, and moves none in code or when asked to leave them out', () => {
    expect(reportNotes(read('<table><tr><td><img src="a">Ann</td></tr></table>').report)).toContain(
      'A picture in its tables was moved out of them: a table holds words alone.'
    );
    const code = read('<pre><table><tr><td><img src="a">Ann</td></tr></table></pre>');
    expect(code.report.tablePictures).toBe(0);
    const out = read('<table><caption><img src="cap"></caption><tr><td><img src="a">Ann</td></tr></table>', { tablePictures: false });
    expect(shape(out.text)).toEqual([[['Ann']]]);
    expect(out.report.tablePictures).toBe(0);
  });
});
