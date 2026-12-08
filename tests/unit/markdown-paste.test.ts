/**
 * Plain text pasted into the post writer (#2220): read as Markdown only when it is written in Markdown, with any HTML
 * in it kept as its words.
 */
import { describe, expect, it } from 'vitest';
import { looksLikeMarkdown, markdownToHtml, pastedMarkdownHtml } from '../../src/shared/markdown-html';
import { cpuTime } from './cpu-time';

describe('plain text pasted as Markdown', () => {
  it('knows a draft written in Markdown by its blocks or its marked words', () => {
    for (const md of [
      '# Title',
      '###### Small',
      '```\ncode\n```',
      '~~~js\nx\n~~~',
      '- one\n- two',
      '1. first\n2. second',
      '> Said well.',
      '| a | b |\n| - | - |',
      'Some **bold** words',
      'Some __bold__ words',
      'Some *italic* words',
      'Run `npm test` now',
      'Not ~~this~~ that',
      'Read [the guide](https://example.com/guide)',
      '![A picture](pic.png)',
      '- [ ] One task',
      'An _italic_ word',
      '__Important__.',
      'Mail <mailto:me@example.com>',
      'See <https://example.com>',
      `Run \`${'x'.repeat(220)}\` now`,
      'See [the docs][docs].\n\n[docs]: https://example.com/docs',
      'Title\n=====',
      'Run `https://example.com` now',
      '[https://example.com](https://example.com)'
    ])
      expect(looksLikeMarkdown(md), md).toBe(true);
  });

  it('leaves prose with a lone mark in it as words', () => {
    for (const text of [
      '',
      'Just words.',
      'line one\nline two',
      'snake_case_name and __init__.py',
      '5 * 3 * 2 = 30',
      'a*b and c*d',
      '#hashtag and #2220',
      'https://example.com/a_b_c?x=*y*',
      'mail me@example.com',
      '- only one item',
      'a | b without a rule',
      '\\*\\*not bold\\*\\*',
      '<p>Some <b>HTML</b></p>',
      '>50% of readers use mobile.',
      '```\nan opening fence alone',
      'See (https://example.com/search?q=*draft*) for details',
      'Go to www.example.com/*draft* or http://example.com/__x__ now',
      '=====\nunder nothing',
      '    A | B\n    --- | ---'
    ])
      expect(looksLikeMarkdown(text), text).toBe(false);
  });

  it('keeps HTML written in pasted Markdown as its words, where a post imported from Markdown keeps its tags', () => {
    const md = '**Kept** <b>raw</b>\n\n<div>block</div>';
    expect(pastedMarkdownHtml(md)).toBe('<p><strong>Kept</strong> &lt;b&gt;raw&lt;/b&gt;</p>\n<p>&lt;div&gt;block&lt;/div&gt;</p>');
    expect(markdownToHtml(md)).toBe('<p><strong>Kept</strong> <b>raw</b></p>\n<div>block</div>');
  });

  it('keeps HTML as its words in every block that holds words: an item, a quote, a cell and a link', () => {
    const html = pastedMarkdownHtml(
      '- <b>one</b>\n- two\n\n> <i>said</i>\n\n| <u>a</u> | b |\n| - | - |\n| c | d |\n\n[<em>x</em>](https://example.com)'
    );
    expect(html).not.toMatch(/<(?:b|i|u|em)>/);
    for (const tag of ['b', 'i', 'u', 'em']) expect(html).toContain(`&lt;${tag}&gt;`);
  });

  it('keeps an address in angle brackets a link', () => {
    expect(pastedMarkdownHtml('**See** <https://example.com>')).toBe(
      '<p><strong>See</strong> <a href="https://example.com">https://example.com</a></p>'
    );
    expect(pastedMarkdownHtml('**Mail** <me@example.com>')).toBe(
      '<p><strong>Mail</strong> <a href="mailto:me@example.com">me@example.com</a></p>'
    );
  });

  it('ends a quote at a line without its mark that starts a block of its own, and carries its words on otherwise', () => {
    expect(markdownToHtml('> Best in town.\n- one\n- two')).toBe(
      '<blockquote><p>Best in town.</p></blockquote>\n<ul><li>one</li><li>two</li></ul>'
    );
    expect(markdownToHtml('> Said\n1. New')).toBe('<blockquote><p>Said</p></blockquote>\n<ol><li>New</li></ol>');
    expect(markdownToHtml('> Said\n## Next')).toBe('<blockquote><p>Said</p></blockquote>\n<h2>Next</h2>');
    expect(markdownToHtml('> Said\n---')).toBe('<blockquote><p>Said</p></blockquote>\n<hr>');
    expect(markdownToHtml('> Said\n```\ncode\n```')).toBe('<blockquote><p>Said</p></blockquote>\n<pre>code</pre>');
    expect(markdownToHtml('> Said\nand went on')).toBe('<blockquote><p>Said\nand went on</p></blockquote>');
    // A numbered item from 2 cannot interrupt a paragraph: it is the quote's words.
    expect(markdownToHtml('> First point\n2. Still quoted')).toBe('<blockquote><p>First point\n2. Still quoted</p></blockquote>');
    // A heading leaves no paragraph open for a line to go on with.
    expect(markdownToHtml('> ## Heading\nOutside')).toBe('<blockquote><h2>Heading</h2></blockquote>\n<p>Outside</p>');
    // Once the quote holds a list, a numbered item after it is a list of its own.
    expect(markdownToHtml('> 1. Inside\n2. Outside')).toBe('<blockquote><ol><li>Inside</li></ol></blockquote>\n<ol><li>Outside</li></ol>');
    // A paragraph after the list, past a blank line, has ended it: the numbered line is that paragraph's words again.
    expect(markdownToHtml('> - Item\n>\n> First point\n2. Still quoted')).toBe(
      '<blockquote><ul><li>Item</li></ul>\n<p>First point\n2. Still quoted</p></blockquote>'
    );
    // Lines that go on with the quote's paragraph are never its list, whatever they look like.
    expect(markdownToHtml('> First\n2. still\n3. more')).toBe('<blockquote><p>First\n2. still\n3. more</p></blockquote>');
    expect(markdownToHtml('> - Parent\nstill the parent')).toBe('<blockquote><ul><li>Parent\nstill the parent</li></ul></blockquote>');
  });

  it('ends a list at a line without indent that starts a block of its own', () => {
    expect(markdownToHtml('- Coffee\n- Cake\n## Opening hours')).toBe('<ul><li>Coffee</li><li>Cake</li></ul>\n<h2>Opening hours</h2>');
    expect(markdownToHtml('- Coffee\n> Said')).toBe('<ul><li>Coffee</li></ul>\n<blockquote><p>Said</p></blockquote>');
    expect(markdownToHtml('- Coffee\n***')).toBe('<ul><li>Coffee</li></ul>\n<hr>');
    expect(markdownToHtml('- Coffee\nand cake')).toBe('<ul><li>Coffee\nand cake</li></ul>');
  });

  it('knows a link whose address has brackets in it', () => {
    expect(looksLikeMarkdown('[Pricing](https://example.com/plans_(2026))')).toBe(true);
    expect(pastedMarkdownHtml('[Pricing](https://example.com/plans_(2026))')).toBe(
      '<p><a href="https://example.com/plans_(2026)">Pricing</a></p>'
    );
  });

  it('reads a list of tasks as one', () => {
    expect(pastedMarkdownHtml('- [x] Shipped\n- [ ] Publish')).toBe(
      '<ul class="so-task-list"><li class="so-task-done">Shipped</li><li>Publish</li></ul>'
    );
  });

  it('reads a table’s line of dashes cell by cell, as the import always has', () => {
    for (const rule of ['| - | - |', '|:-|-:|', '- | -', ' --- ', '|---|'])
      expect(markdownToHtml(`a | b\n${rule}`), rule).toMatch(/^<table>/);
    for (const rule of ['| - | x |', '|  |', '| -- | - | |']) expect(markdownToHtml(`a | b\n${rule}`), rule).not.toMatch(/<table>/);
  });

  it('reads a long paste in good time, and one with a run of spaces no draft has as written', async () => {
    const spent = await cpuTime(() => {
      expect(looksLikeMarkdown(`a | b\n| -${' '.repeat(150)}x\n`.repeat(1800))).toBe(false);
      expect(looksLikeMarkdown('['.repeat(290_000))).toBe(false);
      expect(looksLikeMarkdown('**a '.repeat(70_000))).toBe(false);
    });
    expect(spent).toBeLessThan(1500);
    expect(looksLikeMarkdown(`**a**${' '.repeat(200)}`)).toBe(false);
    expect(looksLikeMarkdown(`**a**${' '.repeat(199)}`)).toBe(true);
    expect(looksLikeMarkdown(`# Heading${'\u00a0'.repeat(200)}tail`)).toBe(false);
    expect(looksLikeMarkdown(`**a**${'\t'.repeat(200)}`)).toBe(false);
  });

  it('reads nothing from plain text that is not Markdown or is too long to read', () => {
    expect(pastedMarkdownHtml('Just words.')).toBe('');
    expect(pastedMarkdownHtml(`**a** ${'x'.repeat(300_000 - 6)}`)).not.toBe('');
    expect(pastedMarkdownHtml(`**a** ${'x'.repeat(300_000 - 5)}`)).toBe('');
  });
});
