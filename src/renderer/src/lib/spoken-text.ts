/**
 * A model reply as a screen reader should hear it: the words the Markdown renderer shows, with none of its syntax.
 * It reads the same blocks and spans the chat draws (model-text.ts), so what is heard is what is seen: no heading
 * hashes, emphasis marks, backticks, fences, table pipes or link addresses, and an `@` mention is its name.
 */
import { mentionSpans } from '@shared/chat-mentions';
import { textBlocks, textSpans, type TextBlock, type TextSpan } from './model-text';

/** The most words of a reply that are announced; the rest is in the chat. */
const MAX_CHARS = 280;

function spansText(spans: TextSpan[]): string {
  let out = '';
  for (const s of spans) {
    if (typeof s === 'string') out += s;
    else if (s.kind === 'br') out += ' ';
    else if (s.kind === 'code') out += s.text;
    else out += spansText(s.spans);
  }
  return out;
}

const inline = (text: string) => spansText(textSpans(text)).replace(/\s+/g, ' ').trim();

/** A sentence ends in a mark, so a heading or an item read after it is not run on. */
const sentence = (text: string) => (!text || /[.!?:;…]$/.test(text) ? text : `${text}.`);

function blockText(b: TextBlock): string[] {
  switch (b.kind) {
    case 'p':
    case 'lead':
      return [sentence(inline(b.lines.join('\n')))];
    case 'code':
      // Never read character by character.
      return [`Code block, ${b.lines.length} ${b.lines.length === 1 ? 'line' : 'lines'}.`];
    case 'ul':
    case 'ol':
      return b.items.flatMap((item) => [sentence(inline(item.lines.join('\n'))), ...item.blocks.flatMap(blockText)]);
    case 'quote':
      return b.blocks.flatMap(blockText);
    case 'table':
      return [b.head, ...b.rows].map((row) => sentence(row.map(inline).filter(Boolean).join(', ')));
    case 'hr':
      return [];
  }
}

/** The reply as plain sentences, cut at a word when it is long. */
export function spokenText(text: string): string {
  // A mention is its name, whatever its token carries.
  let named = '';
  let at = 0;
  for (const s of mentionSpans(text)) {
    named += text.slice(at, s.start) + s.mention.label;
    at = s.end;
  }
  named += text.slice(at);
  const plain = textBlocks(named).flatMap(blockText).filter(Boolean).join(' ');
  if (plain.length <= MAX_CHARS) return plain;
  const cut = plain
    .slice(0, MAX_CHARS)
    .replace(/\s+\S*$/, '')
    .replace(/[\s,;:]+$/, '');
  return `${cut}…`;
}
