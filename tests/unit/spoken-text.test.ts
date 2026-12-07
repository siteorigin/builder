/** A finished reply is announced as plain words: none of the Markdown the chat draws as formatting (#4190). */
import { describe, expect, it } from 'vitest';
import { spokenText } from '../../src/renderer/src/lib/spoken-text';
import { mentionToken } from '../../src/shared/chat-mentions';

describe('spokenText', () => {
  it('reads headings, lists, emphasis, code, a link and a mention as plain text', () => {
    const mention = mentionToken({ kind: 'page', pageId: 'pg_1', label: 'Pricing' });
    const text = [
      '## Typography & Layout',
      '',
      '1. **Refine the hero** — tighten `h1.hero-title`',
      '2. Use _lighter_ weights, see [the guide](https://example.com/guide)',
      '',
      '```css',
      '.hero { color: red; }',
      'h1 { margin: 0; }',
      '```',
      '',
      `Check ${mention} next.`
    ].join('\n');
    const said = spokenText(text);
    expect(said).toBe(
      'Typography & Layout. Refine the hero — tighten h1.hero-title. Use lighter weights, see the guide. Code block, 2 lines. Check Pricing next.'
    );
    expect(said).not.toMatch(/[#*_`|]|https?:|\]\(|@\[/);
    expect(said).not.toContain('color: red');
  });

  it('reads a table by its cells, without pipes', () => {
    const said = spokenText('| Name | Size |\n| --- | --- |\n| Hero | 48px |');
    expect(said).toBe('Name, Size. Hero, 48px.');
  });

  it('keeps a plain sentence as it is', () => {
    expect(spokenText('Done. The site is unchanged.')).toBe('Done. The site is unchanged.');
  });

  it('cuts a long reply at a word', () => {
    const said = spokenText(`${'word '.repeat(200)}`);
    expect(said.length).toBeLessThanOrEqual(285);
    expect(said.endsWith('word…')).toBe(true);
  });

  it('keeps an empty table cell in its column', () => {
    expect(spokenText('| Name | Test | Deploy |\n| --- | --- | --- |\n| Hero | | Failed |')).toBe(
      'Name, Test, Deploy. Hero, blank, Failed.'
    );
  });

  it('reads a mention named like Markdown as its name, leaving the prose around it', () => {
    const mention = mentionToken({ kind: 'page', pageId: 'pg_1', label: '~~~Draft' });
    expect(spokenText(`${mention}\n\nThe rest stays.`)).toBe('~~~Draft. The rest stays.');
  });

  it('keeps a word that ends exactly at the limit', () => {
    const said = spokenText(`${'word '.repeat(55)}exact next`);
    expect(said.endsWith('exact…')).toBe(true);
  });
});
