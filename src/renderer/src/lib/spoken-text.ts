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
      return [b.head, ...b.rows].map((row) => sentence(row.map((cell) => inline(cell) || 'blank').join(', ')));
    case 'hr':
      return [];
  }
}

/** The reply as plain sentences, cut at a word when it is long. */
export function spokenText(text: string): string {
  // A mention is its name, whatever its token carries. A name is put back after the parse, never into it, so one that
  // looks like Markdown (a fence, a pipe) cannot change how the rest reads.
  const names: string[] = [];
  let marked = '';
  let at = 0;
  for (const s of mentionSpans(text)) {
    marked += `${text.slice(at, s.start)}\uE000${names.length}\uE001`;
    names.push(s.mention.label);
    at = s.end;
  }
  marked += text.slice(at);
  const plain = textBlocks(marked)
    .flatMap(blockText)
    .filter(Boolean)
    .join(' ')
    .replace(/\uE000(\d+)\uE001/g, (_, n) => names[Number(n)] ?? '');
  if (plain.length <= MAX_CHARS) return plain;
  let end = MAX_CHARS;
  // Never inside an emoji's pair of units.
  if (/[\uD800-\uDBFF]/.test(plain[end - 1])) end--;
  // Back to a word's end, unless the cut already falls between words.
  const head = /\s/.test(plain[end]) ? plain.slice(0, end) : plain.slice(0, end).replace(/\s+\S*$/, '');
  return `${(head || plain.slice(0, end)).replace(/[\s,;:]+$/, '')}…`;
}
