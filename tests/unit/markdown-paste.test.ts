/**
 * Plain text pasted into the post writer (#2220): read as Markdown only when it is written in Markdown, with any HTML
 * in it kept as its words.
 */
import { describe, expect, it } from 'vitest';
import { looksLikeMarkdown, markdownToHtml, pastedMarkdownHtml } from '../../src/shared/markdown-html';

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
      '![A picture](pic.png)'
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
      '<p>Some <b>HTML</b></p>'
    ])
      expect(looksLikeMarkdown(text), text).toBe(false);
  });

  it('keeps HTML written in pasted Markdown as its words, where a post imported from Markdown keeps its tags', () => {
    const md = '**Kept** <b>raw</b>\n\n<div>block</div>';
    expect(pastedMarkdownHtml(md)).toBe('<p><strong>Kept</strong> &lt;b&gt;raw&lt;/b&gt;</p>\n<p>&lt;div&gt;block&lt;/div&gt;</p>');
    expect(markdownToHtml(md)).toBe('<p><strong>Kept</strong> <b>raw</b></p>\n<div>block</div>');
  });

  it('keeps an address in angle brackets a link', () => {
    expect(pastedMarkdownHtml('**See** <https://example.com>')).toBe('<p><strong>See</strong> <a href="https://example.com">https://example.com</a></p>');
  });

  it('reads nothing from plain text that is not Markdown or is too long to read', () => {
    expect(pastedMarkdownHtml('Just words.')).toBe('');
    expect(pastedMarkdownHtml(`**a** ${'x'.repeat(1_000_001)}`)).toBe('');
  });
});
