/** Model text read as it streams in: the same blocks as reading it whole, with the finished ones read once (#4306). */
import { describe, expect, it } from 'vitest';
import { streamedBlocks, textBlocks, type StreamedText } from '../../src/renderer/src/lib/model-text';

/** A small seeded generator, so a failure can be run again. */
function random(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

/** Streams `text` in pieces of `sizes()` characters and checks every read against reading the text so far whole. */
function stream(text: string, sizes: () => number): StreamedText {
  let read: StreamedText | undefined;
  for (let at = 0; at < text.length;) {
    at = Math.min(text.length, at + sizes());
    const now = text.slice(0, at);
    read = streamedBlocks(now, read);
    expect(read.blocks, JSON.stringify(now)).toEqual(textBlocks(now));
  }
  return read!;
}

/** A long answer as models write them: paragraphs, a list, a table, code and a closing line. */
const reply = [
  'Here is what I found on your site.',
  '',
  'Most of your pages already open with a strong image, but a few start with text alone:',
  '',
  ...['Home', 'About', 'Services', 'Pricing', 'Team'].map(
    (p, i) => `${i + 1}. **${p}**: no image yet, see [the guide](https://example.com/${i}).`
  ),
  '',
  'Here is how the pages compare today:',
  '',
  '| Page | Image | Words |',
  '| --- | --- | ---: |',
  '| Home | none | 120 |',
  '| About | photo | 340 |',
  '',
  '## What to do next',
  'Swap the opening section for one with an image:',
  '',
  '```svelte',
  '<Hero image="team.jpg">',
  '',
  '  <h1>Welcome</h1>',
  '</Hero>',
  '```',
  '',
  '> A wide crop keeps the heading readable.',
  '',
  '---',
  '',
  'That is everything for this question.'
].join('\n');

/** Texts whose later lines change what earlier ones are: fences, lists across blank lines, tables, quotes. */
const tricky = [
  reply,
  reply.replace(/\n/g, '\r\n'),
  reply.replace(/\n/g, '\r'),
  'Intro\n\n```\ncode\n\nmore code\n\nstill code\n```\n\nAfter.',
  'Intro\n\n- one\n\n  ```\n  code\n\nnot indented but in the fence\n  ```\n\nAfter the list.',
  '- ```\n  fenced in the item\n\nStill in it\n  ```\nOut.',
  '- one\n\nA paragraph between.\n\n- two\n\n1. three\n\n1) four',
  'Text\n\n| a | b |\n|---|---|\n| 1 | 2 |\nafter row\n\n| c |\n| - |',
  '| a | b |\n\n| a | b |\n|--',
  'Para\n\n#\n\n- one\n\n# \n\n- two\n\n>\n\n- three',
  'Para\n\n>\n> quoted\n\n- item\n\n> - quoted item\n\nEnd',
  '~~~ js\nconst a = 1;\n~~~~\n\n````\n```\n````\n\nDone',
  '\t- tab item\n\t\t```\n\tcode\n\n\t\t```\nAfter',
  `${Array.from({ length: 10 }, (_, d) => `${'  '.repeat(d)}- level ${d}`).join('\n')}\n${'  '.repeat(10)}\`\`\`\n\nPlain\n\n\`\`\`\n\nEnd`,
  'One [link](https://example.com/a\nb) across lines\n\nand [another](https://example.com/b) that is whole.\n\nhttps://example.com/c'
];

/** Lines from every kind of block, at every indent that matters, to be put together at random. */
const pieces = [
  '',
  '',
  '',
  'text',
  'more text **bold',
  'closing** and `code`',
  '```',
  '```js',
  '~~~',
  '````',
  '  ```',
  '    ```',
  '- item',
  '* item',
  '1. first',
  '2) second',
  '  - nested',
  '    - deeper',
  '      - deepest ```',
  '- ```',
  '  code under item',
  '| a | b |',
  '|---|---|',
  '| 1 | 2 |',
  '> quote',
  '>',
  '> ```',
  '# ',
  '## Heading',
  '#',
  '***',
  '---',
  '- - -',
  '\tindented',
  '\t- tab item',
  '[words](https://example.com/x',
  ') closed'
];

describe('streamed model text', () => {
  it('reads every step of a streamed reply as reading it whole, whatever the size of the pieces', () => {
    for (const text of tricky) for (const size of [1, 2, 4, 7, 23]) stream(text, () => size);
  });

  it('reads random mixes of every kind of block as reading them whole', () => {
    const next = random(4306);
    for (let n = 0; n < 1500; n++) {
      const lines = Array.from({ length: 1 + Math.floor(next() * 14) }, () => {
        const piece = pieces[Math.floor(next() * pieces.length)];
        return ' '.repeat(Math.floor(next() * 3) === 0 ? Math.floor(next() * 20) : 0) + piece;
      });
      const breaks = ['\n', '\n', '\r\n', '\r'];
      const text = lines.reduce((all, line, i) => (i ? all + breaks[Math.floor(next() * breaks.length)] : '') + line, '');
      const read = stream(text, () => 1 + Math.floor(next() * 6));
      // A reply replaced whole, keeping some of its start, reads as the new text read whole.
      const other = tricky[Math.floor(next() * tricky.length)];
      const replaced = text.slice(0, Math.floor(next() * (text.length + 1))) + other.slice(Math.floor(next() * other.length));
      expect(streamedBlocks(replaced, read).blocks, JSON.stringify(replaced)).toEqual(textBlocks(replaced));
    }
  });

  it('keeps the blocks it settled as the same objects, and reads only what came after them', () => {
    let read = streamedBlocks('First paragraph.\n\nSecond');
    expect(read.readFrom).toBe(0);
    // The line after the cut is still coming in: it could yet be a list item, so nothing settles.
    expect(read.settled).toBe(0);
    read = streamedBlocks('First paragraph.\n\nSecond paragraph.\n\nThird', read);
    const [first] = read.blocks;
    expect(read.settled).toBe('First paragraph.\n\n'.length);
    expect(read.settledBlocks).toEqual([first]);
    expect(read.settledBlocks[0]).toBe(first);
    read = streamedBlocks('First paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n\n- a', read);
    expect(read.readFrom).toBe('First paragraph.\n\n'.length);
    expect(read.settled).toBe('First paragraph.\n\nSecond paragraph.\n\n'.length);
    const [, second] = read.blocks;
    expect(read.blocks[0]).toBe(first);
    read = streamedBlocks('First paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n\n- a list\n- and more', read);
    expect(read.blocks[0]).toBe(first);
    expect(read.blocks[1]).toBe(second);
    expect(read.blocks).toEqual(textBlocks('First paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n\n- a list\n- and more'));
  });

  it('reads the text again when the line that settled a cut is replaced, not only when the settled text is', () => {
    // A heading followed by a line settles before that line; the same heading followed by a table's rule is a table.
    const before = streamedBlocks('# a | b\nnext\n');
    expect(before.settled).toBe('# a | b\n'.length);
    expect(streamedBlocks('# a | b\n- | -\n', before).blocks).toEqual(textBlocks('# a | b\n- | -\n'));
    expect(streamedBlocks('Text\n\nnext\n- b\n', streamedBlocks('Text\n\nnext\nmore\n')).blocks).toEqual(textBlocks('Text\n\nnext\n- b\n'));
  });

  it('never cuts before a line that can join the list before it or make no block, nor before a line still coming in', () => {
    // A bare ">" makes no block, so the list after it is the list before it carried on.
    const quote = streamedBlocks('- a\n\n>\n\n- b', streamedBlocks('- a\n\n>\n'));
    expect(quote.blocks).toEqual([
      {
        kind: 'ul',
        items: [
          { lines: ['a'], blocks: [] },
          { lines: ['b'], blocks: [] }
        ]
      }
    ]);
    // A "-" still coming in is a paragraph so far, and a list item once its words arrive.
    const item = streamedBlocks('- a\n\n- b', streamedBlocks('- a\n\n-'));
    expect(item.blocks).toEqual([
      {
        kind: 'ul',
        items: [
          { lines: ['a'], blocks: [] },
          { lines: ['b'], blocks: [] }
        ]
      }
    ]);
  });

  it('settles at the last cut it can, and keeps it when a replaced reply changes only what came after it', () => {
    expect(streamedBlocks('A\n\nB\n\nC\n').settled).toBe('A\n\nB\n\n'.length);
    const before = streamedBlocks('A\n\nB\nold');
    expect(before.settled).toBe('A\n\n'.length);
    const after = streamedBlocks('A\n\nB\nnew', before);
    expect(after.readFrom).toBe('A\n\n'.length);
    expect(after.blocks[0]).toBe(before.blocks[0]);
    expect(after.blocks).toEqual(textBlocks('A\n\nB\nnew'));
  });

  it('reads the text whole again when it does not carry on from what was settled', () => {
    const read = streamedBlocks('One.\n\nTwo.\n\nThree', streamedBlocks('One.\n\nTwo.\n\nThr'));
    expect(read.settled).toBeGreaterThan(0);
    const other = streamedBlocks('Another reply.\n\nTwo.', read);
    expect(other.readFrom).toBe(0);
    expect(other.blocks).toEqual(textBlocks('Another reply.\n\nTwo.'));
  });

  it('reads a long reply streamed four characters at a time from its start only until its first block settles', () => {
    let read: StreamedText | undefined;
    let longest = 0;
    let settledOnce = false;
    for (let at = 4; at < reply.length + 4; at += 4) {
      read = streamedBlocks(reply.slice(0, at), read);
      if (settledOnce) expect(read.readFrom).toBeGreaterThan(0);
      settledOnce ||= read.settled > 0;
      if (settledOnce) longest = Math.max(longest, Math.min(at, reply.length) - read.settled);
    }
    expect(read!.blocks).toEqual(textBlocks(reply));
    // Once a block settles, only the last block or two are read again: the longest is the list and the line before it,
    // held until the line after the list is whole.
    expect(longest).toBeLessThanOrEqual(reply.indexOf('\n\n| Page') - reply.indexOf('Most') + 4);
    expect(read!.settled).toBe(reply.indexOf('\n---\n') + 1);
  });
});
