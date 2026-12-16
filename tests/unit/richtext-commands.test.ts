import { describe, expect, it } from 'vitest';
import {
  addItem,
  applyTextEdit,
  linkAt,
  listState,
  moveItem,
  pasteEdit,
  removeItem,
  removeLink,
  setLink,
  toggleBlock,
  toggleList,
  blockState,
  typedLink,
  type TextAt,
  type TextEdit
} from '../../src/renderer/src/lib/richtext-commands';
import { linkFromTarget, parseRichText, type RichPages } from '../../src/shared/richtext';
import type { RichSpan, RichText } from '../../src/shared/types';

const pages: RichPages = { pg_about: { id: 'pg_about', route: '/about/' } };

/** Text with the selection marked: `[` and `]` around it, or `|` for a caret. */
function at(marked: string, plainAs?: TextAt['plainAs']): TextAt {
  const caret = marked.indexOf('|');
  if (caret >= 0) return { text: marked.replace('|', ''), start: caret, end: caret, plainAs };
  const start = marked.indexOf('«');
  const end = marked.indexOf('»') - 1;
  return { text: marked.replace('«', '').replace('»', ''), start, end, plainAs };
}
/** The text after the edit, with its selection marked the same way. */
function after(a: TextAt, e: TextEdit | string | null): string {
  if (!e || typeof e === 'string') throw new Error(`no edit: ${e}`);
  const t = applyTextEdit(a.text, e);
  return e.start === e.end
    ? t.slice(0, e.start) + '|' + t.slice(e.start)
    : t.slice(0, e.start) + '«' + t.slice(e.start, e.end) + '»' + t.slice(e.end);
}
const blocks = (text: string, plainAs?: TextAt['plainAs']) =>
  parseRichText(text, { markdown: true, link: (t, n) => linkFromTarget(t, pages, n), plainAs });

describe('Inspector list commands', () => {
  it('turns the selected paragraphs into a bulleted list, keeping their marks and links', () => {
    const a = at('«One **bold**\n\nTwo [link](/about/)»\n\nAfter');
    const out = after(a, toggleList(a, 'ul'));
    // Items are one line each, and the list stays apart from the paragraph after it, as the field saves it.
    expect(out).toBe('- «One **bold**\n- Two [link](/about/)»\n\nAfter');
    expect(blocks(out.replace(/[«»]/g, ''))).toEqual([
      {
        type: 'ul',
        items: [
          [{ text: 'One ' }, { text: 'bold', strong: true }],
          [{ text: 'Two ' }, { text: 'link', link: { type: 'page', target: 'pg_about' } }]
        ]
      },
      { type: 'p', spans: [{ text: 'After' }] }
    ]);
  });

  it('switches a whole list to the other kind, and turns items of its own kind back into paragraphs', () => {
    const a = at('Intro\n\n- One\n- T|wo\n- Three\n\nAfter');
    expect(after(a, toggleList(a, 'ol'))).toBe('Intro\n\n1. One\n2. T|wo\n3. Three\n\nAfter');
    const b = at('«- One\n- Two»');
    expect(after(b, toggleList(b, 'ol'))).toBe('1. «One\n2. Two»');
    // The numbered list split in two starts again at 1, as the field saves it.
    const c = at('1. One\n2. T|wo\n3. Three');
    expect(after(c, toggleList(c, 'ol'))).toBe('1. One\n\nT|wo\n\n1. Three');
    expect(blocks('1. One\n\nTwo\n\n1. Three')).toEqual([
      { type: 'ol', items: [[{ text: 'One' }]] },
      { type: 'p', spans: [{ text: 'Two' }] },
      { type: 'ol', items: [[{ text: 'Three' }]] }
    ]);
    // One that begins at 3 keeps its number through its commands, and what is split off it starts at 1.
    const from3 = at('3. Build\n4. F|ire\n5. Paint');
    expect(after(from3, toggleList(from3, 'ol'))).toBe('3. Build\n\nF|ire\n\n1. Paint');
    expect(after(from3, addItem(from3))).toBe('3. Build\n4. Fire\n5. «New item»\n6. Paint');
    expect(after(from3, removeItem(from3))).toBe('3. Build|\n4. Paint');
    expect(after(from3, moveItem(from3, -1))).toBe('3. F|ire\n4. Build\n5. Paint');
    const top = at('3. Bu|ild\n4. Fire');
    expect(after(top, removeItem(top))).toBe('3. |Fire');
    // Another list right after it, its numbers marked another way, stays apart.
    const beside = at('1. A\n2. B|\n\n5) C\n6) D');
    expect(after(beside, removeItem(beside))).toBe('1. A|\n\n5) C\n6) D');
    const second = at('1. A\n\n5) C|');
    expect(after(second, addItem(second))).toBe('1. A\n\n5) C\n6) «New item»');
    // Made of a numbered list and what follows it, a list begins where that one did.
    const more = at('«3. A\n4. B\n\nNext»');
    expect(after(more, toggleList(more, 'ol'))).toBe('3. «A\n4. B\n5. Next»');
    const other = at('1. A\n\n5) B\n\n«Next»');
    expect(after(other, toggleList(other, 'ol'))).toBe('1. A\n\n5) B\n\n6) «Next»');
    // A plain line of a field shown as a numbered list is in the list before it, whose mark it has.
    const field = at('1. A\nMid|dle\n5) C', 'ol');
    expect(after(field, removeItem(field))).toBe('1. A|\n5) C');
    // A list that joins a numbered list before it is numbered on from it.
    const joins = at('1. A\n- B|');
    expect(after(joins, toggleList(joins, 'ol'))).toBe('1. A\n2. B|');
    // A selection that reaches outside the list makes all of it the one kind.
    const d = at('«Intro\n- One»\n- Two');
    expect(after(d, toggleList(d, 'ol'))).toBe('1. «Intro\n2. One»\n\n- Two');
    // A selection that ends at the very start of a line leaves that line as it is.
    const e = at('«One\n»Two');
    expect(after(e, toggleList(e, 'ul'))).toBe('- «One\n\n»Two');
  });

  it('keeps words that look like a marker literal when they leave a list', () => {
    const a = at('- |### not a heading');
    const e = toggleList(a, 'ul')!;
    const out = applyTextEdit(a.text, e);
    expect(out).toBe('\\### not a heading');
    expect(e.start).toBe(1);
    expect(blocks(out)).toEqual([{ type: 'p', spans: [{ text: '### not a heading' }] }]);
  });

  it('marks a paragraph as one where plain lines are list items', () => {
    const a = at('- One\n- T|wo', 'ul');
    const out = applyTextEdit(a.text, toggleList(a, 'ul')!);
    expect(out).toBe('- One\n\n\\|Two');
    expect(blocks(out, 'ul')).toEqual([
      { type: 'ul', items: [[{ text: 'One' }]] },
      { type: 'p', spans: [{ text: 'Two' }] }
    ]);
    // Plain lines there are already items.
    expect(listState(at('Plain |item', 'ul'))).toMatchObject({ kind: 'ul', item: true });
  });

  it('starts a list on an empty line with a first item to type over, which is saved as a list', () => {
    const a = at('Intro\n|');
    const out = after(a, toggleList(a, 'ol'));
    expect(out).toBe('Intro\n\n1. «New item»');
    expect(blocks(out.replace(/[«»]/g, ''))).toEqual([
      { type: 'p', spans: [{ text: 'Intro' }] },
      { type: 'ol', items: [[{ text: 'New item' }]] }
    ]);
    const empty = at('|');
    expect(after(empty, toggleList(empty, 'ul'))).toBe('- «New item»');
  });

  it('moves and lists a block that goes on after a line break as one', () => {
    // A line ending in a backslash goes on in the next line: an item with an address in it.
    const a = at('- Studio\\\n12 Harbour La|ne\n- Shop');
    expect(listState(a)).toEqual({ kind: 'ul', item: true, up: false, down: true, index: 0, count: 2 });
    expect(after(a, moveItem(a, 1))).toBe('- Shop\n- Studio\\\n12 Harbour La|ne');
    const p = at('Studio\\\n12 Harbour La|ne');
    const out = applyTextEdit(p.text, toggleList(p, 'ol')!);
    expect(out).toBe('1. Studio\\\n12 Harbour Lane');
    expect(blocks(out)).toEqual([{ type: 'ol', items: [[{ text: 'Studio\n12 Harbour Lane' }]] }]);
  });

  it('reads items with a blank line between them as one list, as the field saves them', () => {
    const a = at('- One|\n\n- Two');
    expect(listState(a)).toEqual({ kind: 'ul', item: true, up: false, down: true, index: 0, count: 2 });
    expect(after(a, moveItem(a, 1))).toBe('- Two\n- One|');
  });

  it('adds an item after the current one with its words selected, numbering the list again', () => {
    const a = at('1. One|\n2. Two\n\nAfter');
    expect(after(a, addItem(a))).toBe('1. One\n2. «New item»\n3. Two\n\nAfter');
    const b = at('- [x] Done|');
    expect(after(b, addItem(b))).toBe('- [x] Done\n- [x] «New item»');
    expect(addItem(at('Not a list|'))).toBeNull();
  });

  it('removes the current item, leaving the caret in the one before or the one after', () => {
    const a = at('1. One\n2. Tw|o\n3. Three');
    expect(after(a, removeItem(a))).toBe('1. One|\n2. Three');
    const b = at('- O|ne\n- Two');
    expect(after(b, removeItem(b))).toBe('- |Two');
    const only = at('Intro\n\n- O|nly\n\nOutro');
    expect(after(only, removeItem(only))).toBe('Intro\n|\n\nOutro');
  });

  it('keeps the caret in the words of an item whose number grows a digit', () => {
    const items = Array.from({ length: 10 }, (_, i) => `${i + 1}. Item ${i + 1}`);
    const a = at(items.join('\n').replace('9. Item 9', '9. It|em 9'));
    expect(after(a, moveItem(a, 1)).split('\n').slice(8)).toEqual(['9. Item 10', '10. It|em 9']);
  });

  it('moves an item up and down inside its list, keeping the caret in its words', () => {
    const a = at('Intro\n\n1. One\n2. Tw|o **bold**\n3. Three');
    expect(after(a, moveItem(a, -1))).toBe('Intro\n\n1. Tw|o **bold**\n2. One\n3. Three');
    expect(after(a, moveItem(a, 1))).toBe('Intro\n\n1. One\n2. Three\n3. Tw|o **bold**');
    // Not past the list's ends, and not out of it.
    expect(moveItem(at('Intro\n- F|irst\n- Second'), -1)).toBeNull();
    expect(moveItem(at('- First\n- Se|cond\n\nOutro'), 1)).toBeNull();
    expect(listState(at('- First\n- Se|cond\n- Third'))).toEqual({ kind: 'ul', item: true, up: true, down: true, index: 1, count: 3 });
    expect(listState(at('- Fi|rst\n- Second'))).toEqual({ kind: 'ul', item: true, up: false, down: true, index: 0, count: 2 });
  });
});

describe('Inspector link commands', () => {
  it('links the selected words, trimming the spaces around them', () => {
    const a = at('Read «about us »today');
    const e = setLink(a, pages, typedLink('/about/', pages)!);
    expect(after(a, e)).toBe('Read «[about us](/about/)» today');
    expect(blocks('Read [about us](/about/) today')).toEqual([
      { type: 'p', spans: [{ text: 'Read ' }, { text: 'about us', link: { type: 'page', target: 'pg_about' } }, { text: ' today' }] }
    ]);
  });

  it('links words to a file of the library to download, and re-points the link it wrote (#3876)', () => {
    const a = at('Get «the menu» here');
    const e = setLink(a, pages, { type: 'document', target: 'a_menu' });
    expect(after(a, e)).toBe('Get «[the menu](document:a_menu)» here');
    // The link it wrote is one it reads: selecting it finds it, and pointing it at another file keeps its words.
    const written = at('Get [the m|enu](document:a_menu) here');
    expect(linkAt(written, pages)).toMatchObject({ kind: 'link' });
    expect(after(written, setLink(written, pages, { type: 'document', target: 'a_talk' }))).toBe('Get «[the menu](document:a_talk)» here');
    expect(blocks('Get [the menu](document:a_menu) here')).toEqual([
      { type: 'p', spans: [{ text: 'Get ' }, { text: 'the menu', link: { type: 'document', target: 'a_menu' } }, { text: ' here' }] }
    ]);
  });

  it('links words inside bold, and refuses a selection that cuts through it', () => {
    const a = at('Meet **«local makers»** here');
    expect(after(a, setLink(a, pages, typedLink('example.com', pages)!))).toBe('Meet **«[local makers](https://example.com)»** here');
    const cut = at('Meet **lo«cal makers** he»re');
    expect(setLink(cut, pages, typedLink('example.com', pages)!)).toMatch(/cutting through bold or italic/);
  });

  it('never takes a list marker into the link', () => {
    const a = at('«- First item»');
    expect(after(a, setLink(a, pages, typedLink('hello@example.com', pages)!))).toBe('- «[First item](mailto:hello@example.com)»');
  });

  it('changes and removes the link the caret is in, keeping its words, marks and new tab', () => {
    const a = at('See [**the** te|am](/about/ "new tab") now');
    expect(linkAt(a, pages)).toMatchObject({ kind: 'link', tokens: [{ target: '/about/', newTab: true }] });
    expect(after(a, setLink(a, pages, typedLink('https://example.com/a_(b)', pages)!))).toBe(
      'See «[**the** team](<https://example.com/a_(b)> "new tab")» now'
    );
    expect(after(a, removeLink(a, pages))).toBe('See «**the** team» now');
  });

  it('opens a link in a new tab, or stops it, when asked, across every part of it and keeping what it tells search engines (#2326)', () => {
    const words = at('Read «about us» today');
    expect(after(words, setLink(words, pages, typedLink('/about/', pages)!, undefined, true))).toBe(
      'Read «[about us](/about/ "new tab")» today'
    );
    // One link over words with different marks is written as one link each: all of them change.
    const run = at('See [**the**](https://example.com "new tab rel=ugc")[ te|am](https://example.com "new tab rel=ugc") now');
    expect(linkAt(run, pages)).toMatchObject({ kind: 'link', tokens: [{ newTab: true }, { newTab: true }] });
    expect(after(run, setLink(run, pages, typedLink('https://example.com', pages)!, undefined, false))).toBe(
      'See «[**the**](https://example.com "rel=ugc")[ team](https://example.com "rel=ugc")» now'
    );
    // Without it, a re-pointed link keeps its own.
    expect(after(run, setLink(run, pages, typedLink('https://example.com', pages)!))).toBe(
      'See «[**the**](https://example.com "new tab rel=ugc")[ team](https://example.com "new tab rel=ugc")» now'
    );
  });

  it('reads escaped brackets as text, not as a link', () => {
    const a = at('A \\[no|t\\](/about/) link');
    expect(linkAt(a, pages)).toBeNull();
    expect(removeLink(a, pages)).toBeNull();
    // Only the opening bracket escaped: still no link.
    expect(linkAt(at('A \\[no|t](/about/) link'), pages)).toBeNull();
  });

  it('keeps two links to the same place apart when their words have the same marks', () => {
    const a = at('[First](/about/) [sec|ond](/about/)');
    expect(linkAt(a, pages)).toMatchObject({ kind: 'link', tokens: [{ labelStart: 18 }] });
    expect(after(a, setLink(a, pages, typedLink('example.com', pages)!))).toBe('[First](/about/) «[second](https://example.com)»');
  });

  it('finds and changes a link whose words hold a line break', () => {
    const a = at('See [First\\\nsec|ond](/about/) here');
    expect(linkAt(a, pages)).toMatchObject({ kind: 'link', tokens: [{ target: '/about/' }] });
    expect(applyTextEdit(a.text, setLink(a, pages, typedLink('example.com', pages)!) as TextEdit)).toBe(
      'See [First\\\nsecond](https://example.com) here'
    );
    expect(applyTextEdit(a.text, removeLink(a, pages)!)).toBe('See First\\\nsecond here');
  });

  it('removes a link over touching words with different marks', () => {
    const a = at('[**A**](/about/)[***|B***](/about/)');
    const out = applyTextEdit(a.text, removeLink(a, pages)!);
    expect(out).toBe('**A**\\|***B***');
    expect(blocks(out)).toEqual([
      {
        type: 'p',
        spans: [
          { text: 'A', strong: true },
          { text: 'B', strong: true, em: true }
        ]
      }
    ]);
  });

  it('changes and removes a link over words with different marks as one link', () => {
    // Where one label would not read back, a link's parts are written one each, touching.
    const a = at('Meet [**local**](/about/)[ mak|ers](/about/) today');
    expect(linkAt(a, pages)).toMatchObject({ kind: 'link', tokens: [{ target: '/about/' }, { target: '/about/' }] });
    expect(after(a, setLink(a, pages, typedLink('example.com', pages)!))).toBe(
      'Meet «[**local**](https://example.com)[ makers](https://example.com)» today'
    );
    expect(after(a, removeLink(a, pages))).toBe('Meet «**local** makers» today');
    // A space outside them parts two links.
    const two = linkAt(at('Meet [**local**](/about/) [mak|ers](/about/) today'), pages);
    expect(two?.kind === 'link' && two.tokens).toHaveLength(1);
  });

  it('removes a link without changing how its words read', () => {
    // At the start of a paragraph, words that look like a heading marker stay words.
    const heading = at('[### Ne|ws](/about/) today');
    const out = applyTextEdit(heading.text, removeLink(heading, pages)!);
    expect(out).toBe('\\### News today');
    expect(blocks(out)).toEqual([{ type: 'p', spans: [{ text: '### News today' }] }]);
    // Bold words that now touch bold words beside them stay two runs, as the field writes them.
    const touching = at('**A**[**|B**](/about/)');
    const joined = applyTextEdit(touching.text, removeLink(touching, pages)!);
    expect(joined).toBe('**A**\\|**B**');
    expect(blocks(joined)).toEqual([{ type: 'p', spans: [{ text: 'AB', strong: true }] }]);
  });

  it('refuses to edit a link the field does not read as one', () => {
    // The italic closes inside the brackets, so the field reads no link here.
    const a = at('*See [gu|ide*](/about/)');
    expect(setLink(a, pages, typedLink('example.com', pages)!)).toMatch(/can’t be changed/);
    expect(removeLink(a, pages)).toBeNull();
  });

  it('reads a typed phone number as one, and a dotted address as a web address', () => {
    expect(typedLink('+1 555 0134', pages)).toEqual({ type: 'tel', target: '+1 555 0134' });
    expect(typedLink('(02) 9876 5432', pages)).toEqual({ type: 'tel', target: '(02) 9876 5432' });
    expect(typedLink('192.168.1.1', pages)).toEqual({ type: 'url', target: 'https://192.168.1.1' });
    expect(typedLink('212.555.0123', pages)).toEqual({ type: 'tel', target: '212.555.0123' });
  });

  it('reads only destinations a link can go to', () => {
    expect(typedLink('javascript:alert(1)', pages)).toBeNull();
    expect(typedLink('/missing/', pages)).toBeNull();
    expect(typedLink('example.com/x', pages)).toEqual({ type: 'url', target: 'https://example.com/x' });
    expect(typedLink('/about/#team', pages)).toEqual({ type: 'page', target: 'pg_about', anchor: 'team' });
    expect(setLink(at('No selection|'), pages, typedLink('/about/', pages)!)).toMatch(/Select the words/);
  });
});

describe('Inspector subheading and quote commands', () => {
  it('makes the line with the caret a Heading 3, and a paragraph again', () => {
    const a = at('Intro\nPla|nning\nAfter');
    const out = after(a, toggleBlock(a, 'h3'));
    expect(out).toBe('Intro\n\n### Pla|nning\n\nAfter');
    const b = at(out);
    expect(blockState(b)).toBe('h3');
    expect(after(b, toggleBlock(b, 'h3'))).toBe('Intro\n\nPla|nning\n\nAfter');
  });

  it('says which block every selected line is, and none for a mix', () => {
    expect(blockState(at('#### O|ne'))).toBe('h4');
    expect(blockState(at('> O|ne'))).toBe('blockquote');
    expect(blockState(at('«### One\n\nTwo»'))).toBeNull();
    expect(blockState(at('«### One\n\n> Two»'))).toBeNull();
  });

  it('changes one kind of block into another, keeping marks and links', () => {
    const a = at('#### «A **bold** [link](/about/)»');
    expect(after(a, toggleBlock(a, 'h3'))).toBe('### «A **bold** [link](/about/)»');
    expect(after(a, toggleBlock(a, 'blockquote'))).toBe('> «A **bold** [link](/about/)»');
  });

  it('makes each selected line its own block, and splits a numbered list around it', () => {
    const a = at('«One\n\nTwo»');
    expect(after(a, toggleBlock(a, 'blockquote'))).toBe('> «One\n\n> Two»');
    const b = at('1. A\n2. B|\n3. C');
    expect(after(b, toggleBlock(b, 'h4'))).toBe('1. A\n\n#### B|\n\n1. C');
  });

  it('starts a block with words selected on an empty line', () => {
    const a = at('Intro\n|');
    expect(after(a, toggleBlock(a, 'h4'))).toBe('Intro\n\n#### «New heading»');
  });

  it('keeps words that look like a marker literal, and returns a line to its list in a list field', () => {
    const a = at('### > |said');
    expect(applyTextEdit(a.text, toggleBlock(a, 'h3')!)).toBe('\\> said');
    const b = at('- A\n\n### B|\n\n- C', 'ul');
    expect(after(b, toggleBlock(b, 'h3'))).toBe('- A\n- B|\n- C');
  });

  it('keeps the caret on its words when a line needs an escape inside them', () => {
    const a = at('### 1|0. Reasons');
    expect(after(a, toggleBlock(a, 'h3'))).toBe('1|0\\. Reasons');
    const b = at('### 10. Rea|sons');
    expect(after(b, toggleBlock(b, 'h3'))).toBe('10\\. Rea|sons');
  });

  it('keeps a line break inside the block it is made from', () => {
    const a = at('One\\\ntw|o');
    const e = toggleBlock(a, 'blockquote')!;
    expect(blocks(applyTextEdit(a.text, e))).toEqual([{ type: 'blockquote', spans: [{ text: 'One\ntwo' }] }]);
  });
});

describe('Inspector paste of formatted text (#2158)', () => {
  const p = (...spans: RichSpan[]) => ({ type: 'p' as const, spans });
  const about = { type: 'page' as const, target: 'pg_about' };
  const linked: RichSpan = { text: 'our story', link: about };
  /** The text after pasting `pasted` at the marked selection, the caret marked; and the blocks it reads as. */
  const pasteAt = (marked: string, pasted: RichText, plainAs?: TextAt['plainAs']) => {
    const a = at(marked, plainAs);
    const made = pasteEdit(a, pasted, pages);
    if (!made) throw new Error('no edit');
    const text = applyTextEdit(a.text, made.edit);
    return {
      text,
      caret: text.slice(0, made.edit.start) + '‸' + text.slice(made.edit.start),
      blocks: blocks(text, plainAs),
      dropped: made.droppedLinks
    };
  };

  it('puts one paragraph among the words where it lands, with its marks and links, its own stars kept as words', () => {
    const out = pasteAt('Read | today', [
      p({ text: 'about ' }, { text: 'us', strong: true }, { text: ' in ' }, linked, { text: ' *now*' })
    ]);
    expect(out.caret).toBe('Read about **us** in [our story](/about/) \\*now\\*‸ today');
    expect(out.blocks).toEqual([
      p({ text: 'Read about ' }, { text: 'us', strong: true }, { text: ' in ' }, linked, { text: ' *now* today' })
    ]);
  });

  it('keeps words at the start of a paragraph that read as a marker as words', () => {
    expect(pasteAt('|', [p({ text: '### News' })]).blocks).toEqual([p({ text: '### News' })]);
    expect(pasteAt('| News', [p({ text: '###' })]).blocks).toEqual([p({ text: '### News' })]);
  });

  it('pastes words into bold or a link as part of it, the link pasted giving way to the one it lands in', () => {
    expect(pasteAt('**|Left**', [p({ text: 'New', strong: true })]).blocks).toEqual([p({ text: 'NewLeft', strong: true })]);
    const out = pasteAt('[our |story](/about/)', [p({ text: 'new', link: { type: 'url', target: 'https://other.test/' } })]);
    expect(out.blocks).toEqual([p({ text: 'our newstory', link: about })]);
    expect(out.dropped).toBe(1);
  });

  it('leaves a paste in a link’s address or a marker to the browser', () => {
    for (const marked of ['[our story](/ab|out/)', '[our story](https://example.com/pa|th)', '1|. First', '##|# First'])
      expect(pasteEdit(at(marked), [p({ text: 'New' })], pages)).toBeNull();
    // Inside the separator that keeps a line a paragraph.
    expect(pasteEdit({ text: '\\|Intro', start: 1, end: 1 }, [p({ text: 'New' })], pages)).toBeNull();
    expect(pasteEdit(at('[our |story](/about/)'), [p({ text: 'X' }), p({ text: 'Y' })], pages)).not.toBeNull();
  });

  it('puts blocks between the two halves of the block they land in, each half keeping its kind', () => {
    const out = pasteAt('- before | after\n- next', [
      { type: 'h3', spans: [{ text: 'Head' }] },
      { type: 'ol', items: [[{ text: 'One' }], [{ text: 'Two', em: true }]] }
    ]);
    expect(out.blocks).toEqual([
      { type: 'ul', items: [[{ text: 'before' }]] },
      { type: 'h3', spans: [{ text: 'Head' }] },
      { type: 'ol', items: [[{ text: 'One' }], [{ text: 'Two', em: true }]] },
      { type: 'ul', items: [[{ text: 'after' }], [{ text: 'next' }]] }
    ]);
    expect(out.caret).toMatch(/2\. \*Two\*‸\n/);
    expect(pasteAt('**be|fore**', [p({ text: 'X' }), p({ text: 'Y' })]).blocks).toEqual([
      p({ text: 'be', strong: true }),
      p({ text: 'X' }),
      p({ text: 'Y' }),
      p({ text: 'fore', strong: true })
    ]);
    // Words after the caret that would read as a marker on a line of their own stay words.
    expect(pasteAt('Hello |* world', [{ type: 'h4', spans: [{ text: 'H' }] }]).blocks).toEqual([
      p({ text: 'Hello' }),
      { type: 'h4', spans: [{ text: 'H' }] },
      p({ text: '* world' })
    ]);
    expect(pasteAt('- Before |[ ] todo', [{ type: 'h4', spans: [{ text: 'H' }] }]).blocks).toEqual([
      { type: 'ul', items: [[{ text: 'Before' }]] },
      { type: 'h4', spans: [{ text: 'H' }] },
      { type: 'ul', items: [[{ text: '[ ] todo' }]] }
    ]);
  });

  it('keeps a block that goes on after a line break whole, the pasted blocks after it', () => {
    expect(pasteAt('Alpha\\\n|Beta', [{ type: 'h3', spans: [{ text: 'Title' }] }]).blocks).toEqual([
      p({ text: 'Alpha\n' }),
      { type: 'h3', spans: [{ text: 'Title' }] },
      p({ text: 'Beta' })
    ]);
  });

  it('replaces an empty item, and a selection across lines, with the pasted blocks', () => {
    expect(pasteAt('Intro\n\n- |', [{ type: 'ul', items: [[{ text: 'A' }], [{ text: 'B' }]] }]).caret).toBe('Intro\n\n- A\n- B‸');
    expect(pasteAt('One «two\n\nthree» four', [p({ text: 'X' }), p({ text: 'Y' })]).blocks).toEqual([
      p({ text: 'One' }),
      p({ text: 'X' }),
      p({ text: 'Y' }),
      p({ text: 'four' })
    ]);
  });

  it('keeps a pasted paragraph a paragraph in a field whose plain lines are list items', () => {
    expect(pasteAt('One\nTwo|', [p({ text: 'Lead' }), { type: 'ul', items: [[{ text: 'Three' }]] }], 'ul').blocks).toEqual([
      { type: 'ul', items: [[{ text: 'One' }], [{ text: 'Two' }]] },
      p({ text: 'Lead' }),
      { type: 'ul', items: [[{ text: 'Three' }]] }
    ]);
    // A paragraph's words written after a separator in a list item stay in it.
    expect(pasteAt('**One**|\\|*two*', [{ type: 'h4', spans: [{ text: 'H' }] }], 'ol').blocks).toEqual([
      { type: 'ol', items: [[{ text: 'One', strong: true }]] },
      { type: 'h4', spans: [{ text: 'H' }] },
      { type: 'ol', items: [[{ text: 'two', em: true }]] }
    ]);
  });

  it('changes only the part of the text the paste does', () => {
    const a = at('First\n\nRead | today\n\nLast');
    expect(pasteEdit(a, [p({ text: 'more', em: true })], pages)!.edit).toEqual({ from: 12, to: 12, insert: '*more*', start: 18, end: 18 });
  });

  it('leaves the paste to the browser where the lines hold a link the field can’t read, or a break would be lost', () => {
    // A link to an address no link here can go to: written again here it would be words.
    expect(pasteEdit(at('[Guide](ftp://files.example/guide) and |'), [p({ text: '!', em: true })], pages)).toBeNull();
    // A post's link, which any text can hold (#2278), is read and written again as it is, and so is a download of a
    // library file (#3876).
    expect(pasteAt('[Spring notes](entry:en_spring?ref=a) and |', [p({ text: '!', em: true })]).text).toBe(
      '[Spring notes](entry:en_spring?ref=a) and *!*'
    );
    expect(pasteAt('[Guide](document:doc_a) and |', [p({ text: '!', em: true })]).text).toBe('[Guide](document:doc_a) and *!*');
    expect(pasteEdit(at('[|](https://example.com)'), [{ type: 'h3', spans: [{ text: 'Title' }] }], pages)).toBeNull();
    expect(pasteEdit(at('Alpha|\\\n\\\n'), [{ type: 'h3', spans: [{ text: 'Title' }] }], pages)).toBeNull();
    // Lines the selection is not in are left as they are, links the field can't read included.
    const out = pasteAt('[Guide](ftp://files.example/guide)\n\n* one\n\nRead | today', [p({ text: 'more', em: true })]);
    expect(out.text).toBe('[Guide](ftp://files.example/guide)\n\n* one\n\nRead *more* today');
  });

  it('leaves the paste to the browser where a selection across lines would take part of a block or a link after it', () => {
    expect(pasteEdit(at('[Guide\\\nnotes](ftp://files.example/guide) and tail|'), [p({ text: 'X', strong: true })], pages)).toBeNull();
    expect(pasteEdit(at('Intro «replace\n»### Keep me'), [{ type: 'h3', spans: [{ text: 'New' }] }], pages)).toBeNull();
    expect(pasteEdit(at('Intro «replace\n[»Keep me](/about/)'), [{ type: 'h3', spans: [{ text: 'New' }] }], pages)).toBeNull();
    expect(pasteEdit(at('1|. '), [p({ text: 'X', strong: true })], pages)).toBeNull();
    expect(pasteEdit(at('A|'), [{ type: 'h3', spans: [{ text: '\uE001' }] }], pages)).toBeNull();
  });

  it('replaces a whole list item with a pasted list of its kind, as one list', () => {
    expect(pasteAt('1. A\n«2. B»\n3. C', [{ type: 'ol', items: [[{ text: 'X' }]] }]).blocks).toEqual([
      { type: 'ol', items: [[{ text: 'A' }], [{ text: 'X' }], [{ text: 'C' }]] }
    ]);
  });

  it('keeps the number a list begins at when something is pasted in it (#5978)', () => {
    const list = (text: string, start?: number): RichText => [
      { type: 'ol', items: [[{ text }]], ...(start === undefined ? {} : { start }) }
    ];
    expect(pasteAt('3. A|B\n4. C', list('X', 7)).caret).toBe('3. A\n4. X‸\n5. B\n6. C');
    expect(pasteAt('3. |B\n4. C', list('X')).caret).toBe('3. X‸\n4. B\n5. C');
    expect(pasteAt('3. A|B\n4. C', [{ type: 'h3', spans: [{ text: 'H' }] }]).caret).toBe('3. A\n\n### H‸\n\n1. B\n2. C');
    expect(pasteAt('Intro|', list('X', 7)).caret).toBe('Intro\n\n7. X‸');
    // On an empty line among its items, nothing else is written.
    expect(pasteAt('3. A\n|\n4. B', [{ type: 'h3', spans: [{ text: 'H' }] }]).caret).toBe('3. A\n### H‸\n4. B');
    // Among lists side by side, each stays its own.
    expect(pasteAt('1. A\n\n5) B|\n\n9. D', list('X')).caret).toBe('1. A\n\n5) B\n6) X‸\n\n9. D');
    // Only a number that marks an item is one: those in an item's words are the author's.
    expect(pasteAt('3. A|B\nModel 37', [p({ text: 'X', strong: true })], 'ol').caret).toBe('3. A**X**‸B\n4. Model 37');
    expect(pasteAt('3. A|B\nModel 37', [{ type: 'h3', spans: [{ text: 'H' }] }], 'ol').caret).toContain('Model 37');
    expect(pasteAt('«8. A\n9. B»\n10. C', [{ type: 'h3', spans: [{ text: 'H' }] }]).caret).toBe('### H‸\n\n1. C');
    expect(pasteAt('9. A\n«10. B»\n11. C', [{ type: 'h3', spans: [{ text: 'H' }] }]).caret).toBe('9. A\n\n### H‸\n\n1. C');
  });

  it('puts the caret after what was pasted where it joins the marks or link beside it', () => {
    expect(pasteAt('|. Plan', [p({ text: '1' })]).caret).toBe('1‸\\. Plan');
    expect(pasteAt('|**Right**', [p({ text: 'X', strong: true })]).caret).toBe('**X‸Right**');
    expect(pasteAt('Left **b|**', [p({ text: 'X', strong: true })]).caret).toBe('Left **bX‸**');
    expect(pasteAt('|[Right](/about/)', [p({ text: 'X', link: about })]).caret).toBe('[X‸Right](/about/)');
  });

  it('numbers a list split around a pasted one as the field reads it', () => {
    const out = pasteAt('1. A|B\n2. C', [{ type: 'ol', items: [[{ text: 'X' }]] }]);
    expect(out.blocks).toEqual([{ type: 'ol', items: [[{ text: 'A' }], [{ text: 'X' }], [{ text: 'B' }], [{ text: 'C' }]] }]);
    expect(out.caret).toBe('1. A\n2. X‸\n3. B\n4. C');
  });

  it('pastes nothing when the copy holds no blocks', () => {
    expect(pasteEdit(at('A|'), [], pages)).toBeNull();
  });
});
