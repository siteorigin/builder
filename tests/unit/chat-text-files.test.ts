/**
 * Text files attached to an AI Chat message as source copy (#1925): read once and checked to be UTF-8 text within the
 * limits, kept whole with the unsent message as it moves, is sent and is tried again, and never imported into Assets.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatTextFile } from '@shared/api';
import {
  checkTextFiles,
  decodeTextFile,
  isTextFileName,
  MAX_TEXT_DRAFT_BYTES,
  MAX_TEXT_FILE_BYTES,
  MAX_TEXT_FILES,
  readTextFile,
  textFileName,
  textFilePart
} from '@shared/chat-text-files';
import { readChosenTextFiles } from '../../src/main/chat-text-files';
import { attachedFileMap, attachedFilesContext } from '@agent/attached-files';

const h = vi.hoisted(() => ({
  state: { snapshot: { workspaceKey: 'w1' }, chatTextFiles: {} } as Record<string, unknown>,
  toasts: [] as Array<{ text: string; tone: string }>,
  imports: 0
}));
vi.mock('../../src/renderer/src/store', () => ({
  api: { project: { importAssets: async () => (h.imports++, { ok: true, assetIds: [] }) } },
  getState: () => h.state,
  setState: (patch: Record<string, unknown>) => Object.assign(h.state, patch),
  toast: (text: string, tone: string) => h.toasts.push({ text, tone })
}));

// Imported by a path held in a variable: the Node type-check project does not take in the renderer's store.
const DRAFTS = '../../src/renderer/src/lib/chatDrafts';
const ATTACH = '../../src/renderer/src/lib/chat-text-attach';
const DROP = '../../src/renderer/src/lib/chat-drop';
type Files = Record<string, ChatTextFile[]>;
const drafts = (await import(/* @vite-ignore */ DRAFTS)) as {
  attachTextFiles(
    files: Files,
    id: string,
    read: Array<{ name: string; text: string }>
  ): { files: Files; added: ChatTextFile[]; notes: string[] };
  moveTextFiles(files: Files, from: string, to: string): Files;
  afterSendTextFiles(files: Files, id: string, sent: string[]): Files;
  cleanTextFiles(raw: unknown): Files;
  textFilesFor(files: Files | undefined, id: string): ChatTextFile[];
  unsentDrafts(
    d: Record<string, string>,
    saved: string[],
    open: string | null,
    images?: Record<string, string[]>,
    files?: Files
  ): Array<{ id: string; text: string; images?: number }>;
  restorePlan(
    remembered: string | undefined,
    active: string,
    saved: string[],
    d: Record<string, string>,
    images?: Record<string, string[]>,
    files?: Files
  ): { kind: string };
  chatStatePatch(prev: object, next: object): { key: string; patch: Record<string, unknown> } | null;
};
type Read = { files: Array<{ name: string; text: string }>; refused: string[] };
const attach = (await import(/* @vite-ignore */ ATTACH)) as {
  splitDrop<F extends { name: string }>(files: F[]): { texts: F[]; others: F[] };
  readDroppedTextFiles(
    files: Array<{ name: string; size: number; slice(a: number, b: number): { arrayBuffer(): Promise<ArrayBuffer> } }>
  ): Promise<Read>;
  attachTextFilesToChat(reading: () => Promise<Read | null>, id: string): Promise<{ added: number; to: string | null }>;
};
const { retargetDrops, draftPending } = (await import(/* @vite-ignore */ DROP)) as {
  retargetDrops(from: string | null, to: string | null): void;
  draftPending(id: string): boolean;
};

const enc = (s: string) => new TextEncoder().encode(s);
const file = (name: string, text: string): ChatTextFile => ({ id: `tf_${name.replace(/\W/g, '').toLowerCase()}`, name, text });
/** A dropped file as the DOM gives it, which says whether it was read. */
const dropped = (name: string, bytes: Uint8Array, size = bytes.byteLength) => {
  const f = {
    name,
    size,
    read: false,
    slice: (a: number, b: number) => ((f.read = true), { arrayBuffer: async () => bytes.slice(a, b).buffer })
  };
  return f;
};

describe('which files can be attached, and how they are read', () => {
  it('takes Markdown, text, CSV, TSV and JSON by extension, in any case', () => {
    for (const n of ['terms.md', 'Post.MARKDOWN', 'notes.txt', '/Users/me/prices.csv', 'C:\\docs\\rates.tsv', 'data.json'])
      expect(isTextFileName(n), n).toBe(true);
    for (const n of ['photo.png', 'guide.pdf', 'md', 'notes.txt.exe', 'README']) expect(isTextFileName(n), n).toBe(false);
  });

  it('reads UTF-8 text exactly, without a byte-order mark, and refuses binary, invalid, empty, oversized and other files by name', () => {
    expect(decodeTextFile('terms.md', enc('# Terms\r\n\n\tCafé “quoted”'))).toEqual({ text: '# Terms\r\n\n\tCafé “quoted”' });
    expect(decodeTextFile('a.csv', new Uint8Array([0xef, 0xbb, 0xbf, ...enc('a,b\n1,2')]))).toEqual({ text: 'a,b\n1,2' });
    expect(decodeTextFile('x.txt', new Uint8Array([0x68, 0x00, 0x69]))).toEqual({ error: '“x.txt” isn’t a text file.' });
    // A vertical tab takes six characters as JSON: a part read of such a file would not fit one result.
    expect(decodeTextFile('vt.txt', enc('a\u000bb'))).toEqual({ error: '“vt.txt” isn’t a text file.' });
    // A form feed takes two, as a tab does: it is text.
    expect(decodeTextFile('ff.txt', enc('a\u000cb'))).toEqual({ text: 'a\u000cb' });
    expect(decodeTextFile('latin.txt', new Uint8Array([0x63, 0x61, 0x66, 0xe9]))).toEqual({
      error: '“latin.txt” isn’t UTF-8 text. Save it as UTF-8 and attach it again.'
    });
    expect(decodeTextFile('blank.md', enc('  \n '))).toEqual({ error: '“blank.md” is empty.' });
    expect(decodeTextFile('none.md', new Uint8Array())).toEqual({ error: '“none.md” is empty.' });
    expect(decodeTextFile('big.csv', new Uint8Array(), 91 * 1024)).toEqual({
      error: '“big.csv” is 91 KB, more than the 64 KB a file can be. Attach a shorter copy.'
    });
    expect(decodeTextFile('pic.png', enc('hi'))).toEqual({
      error: '“pic.png” can’t be attached: only Markdown, text, CSV, TSV and JSON files can be.'
    });
  });

  it('sends a dropped text file to be read and the rest to be imported, reading none past the limit', async () => {
    const md = { name: 'terms.md' };
    const png = { name: 'hero.png' };
    const pdf = { name: 'guide.pdf' };
    expect(attach.splitDrop([png, md, pdf])).toEqual({ texts: [md], others: [png, pdf] });
    const ok = dropped('terms.md', enc('# Terms'));
    const big = dropped('big.json', enc('{}'), MAX_TEXT_FILE_BYTES + 1);
    const bin = dropped('x.txt', new Uint8Array([0, 1, 2]));
    const r = await attach.readDroppedTextFiles([ok, big, bin]);
    expect(r.files).toEqual([{ name: 'terms.md', text: '# Terms' }]);
    expect(r.refused).toEqual([
      '“big.json” is 65 KB, more than the 64 KB a file can be. Attach a shorter copy.',
      '“x.txt” isn’t a text file.'
    ]);
    expect(big.read).toBe(false);
  });

  it('says which dropped file could not be read and keeps the rest, and reads no more than a message carries', async () => {
    const broken = { name: 'gone.md', size: 4, slice: () => ({ arrayBuffer: async () => Promise.reject(new Error('the file is gone.')) }) };
    const r = await attach.readDroppedTextFiles([dropped('a.md', enc('A')), broken, dropped('b.md', enc('B'))]);
    expect(r.files.map((f) => f.name)).toEqual(['a.md', 'b.md']);
    expect(r.refused).toEqual(['“gone.md” couldn’t be read: the file is gone.']);
    const many = ['1', '2', '3', '4', '5', '6'].map((n) => dropped(`${n}.md`, enc(n)));
    const capped = await attach.readDroppedTextFiles(many);
    expect(capped.files.map((f) => f.name)).toEqual(['1.md', '2.md', '3.md', '4.md']);
    expect(capped.refused).toEqual(
      ['5', '6'].map((n) => `“${n}.md” wasn’t attached: a message carries at most ${MAX_TEXT_FILES} text files.`)
    );
    expect(many.map((f) => f.read)).toEqual([true, true, true, true, false, false]);
  });
});

describe('a chosen file read by main', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('reads regular text files, and refuses a link, a binary file, one too large and more than a message carries', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-text-'));
    dirs.push(dir);
    const at = (n: string) => join(dir, n);
    writeFileSync(at('terms.md'), '# Terms\n');
    writeFileSync(at('rows.csv'), 'a,b\n1,2\n');
    writeFileSync(at('big.txt'), 'x'.repeat(MAX_TEXT_FILE_BYTES + 10));
    writeFileSync(at('bin.json'), Buffer.from([0x7b, 0x00, 0x7d]));
    symlinkSync(at('terms.md'), at('link.md'));
    for (const n of ['3.md', '4.md', '5.md']) writeFileSync(at(n), n);
    const r = await readChosenTextFiles([
      at('terms.md'),
      at('link.md'),
      at('big.txt'),
      at('bin.json'),
      at('rows.csv'),
      at('3.md'),
      at('4.md'),
      at('5.md')
    ]);
    expect(r.files).toEqual([
      { name: 'terms.md', text: '# Terms\n' },
      { name: 'rows.csv', text: 'a,b\n1,2\n' },
      { name: '3.md', text: '3.md' },
      { name: '4.md', text: '4.md' }
    ]);
    expect(r.refused).toEqual([
      '“link.md” couldn’t be read: it is a link, not a file.',
      '“big.txt” is 65 KB, more than the 64 KB a file can be. Attach a shorter copy.',
      '“bin.json” isn’t a text file.',
      `“5.md” wasn’t attached: a message carries at most ${MAX_TEXT_FILES} text files.`
    ]);
  });
});

describe('text files with the unsent message', () => {
  it('keeps a very long name short enough to send and reopen, with its extension', () => {
    const long = `${'a'.repeat(250)}.md`;
    const r = drafts.attachTextFiles({}, 'c_a', [{ name: long, text: '# Terms' }]);
    const name = r.added[0].name;
    expect(name).toBe(textFileName(long));
    expect(name.length).toBe(200);
    expect(name.endsWith('….md')).toBe(true);
    expect(checkTextFiles(r.added)).toEqual({ files: r.added });
    expect(drafts.cleanTextFiles(r.files)).toEqual(r.files);
    // Never half an emoji.
    const shortened = textFileName(`${'a'.repeat(194)}😀😀😀.csv`);
    expect(shortened).toBe(`${'a'.repeat(194)}….csv`);
    expect(readTextFile({ id: 'tf_x', name: `${'b'.repeat(194)}😀zzz.tsv`, text: 'x' })?.name).toBe(`${'b'.repeat(194)}….tsv`);
  });

  it('counts a message’s room in bytes of UTF-8, not characters', () => {
    // 22,000 characters of three bytes each: 66,000 bytes, more than a file can be.
    expect(checkTextFiles([file('wide.md', '€'.repeat(22000))])).toMatchObject({ error: expect.stringMatching(/could not be read/) });
    const wide = '€'.repeat(20000);
    const r = drafts.attachTextFiles({}, 'c_w', [
      { name: '1.md', text: wide },
      { name: '2.md', text: wide },
      { name: '3.md', text: wide }
    ]);
    expect(r.added.map((f) => f.name)).toEqual(['1.md', '2.md']);
  });

  it('attaches each file once, while the message and the unsent messages have room', () => {
    const one = drafts.attachTextFiles({}, 'c_a', [
      { name: 'terms.md', text: '# Terms' },
      { name: 'terms.md', text: '# Terms' }
    ]);
    expect(one.added).toHaveLength(1);
    expect(one.added[0]).toMatchObject({ name: 'terms.md', text: '# Terms' });
    expect(one.added[0].id).toMatch(/^tf_[a-z0-9]+$/);
    expect(one.notes).toEqual(['“terms.md” is already in your message.']);
    // Four a message; a fifth is said.
    const four = drafts.attachTextFiles(
      one.files,
      'c_a',
      ['b', 'c', 'd', 'e'].map((n) => ({ name: `${n}.txt`, text: n }))
    );
    expect(drafts.textFilesFor(four.files, 'c_a').map((f) => f.name)).toEqual(['terms.md', 'b.txt', 'c.txt', 'd.txt']);
    expect(four.notes).toEqual([`“e.txt” wasn’t attached: a message carries at most ${MAX_TEXT_FILES} text files.`]);
    // 128 KB a message.
    const big = 'x'.repeat(60 * 1024);
    const sized = drafts.attachTextFiles({}, 'c_b', [
      { name: '1.txt', text: big },
      { name: '2.txt', text: big },
      { name: '3.txt', text: big }
    ]);
    expect(sized.added.map((f) => f.name)).toEqual(['1.txt', '2.txt']);
    expect(sized.notes).toEqual(['“3.txt” wasn’t attached: it would take your message over the 128 KB of text a message can carry.']);
    // 1 MB across the project's unsent messages.
    let all: Files = {};
    for (let i = 0; i < 8; i++)
      all = drafts.attachTextFiles(all, `c_${i}`, [
        { name: 'a.txt', text: big + i },
        { name: 'b.txt', text: big + i + 'b' }
      ]).files;
    const most = 'x'.repeat(MAX_TEXT_FILE_BYTES - 1);
    const over = drafts.attachTextFiles(all, 'c_x', [{ name: 'c.txt', text: most }]);
    expect(
      Object.values(all)
        .flat()
        .reduce((n, f) => n + f.text.length, 0) + most.length
    ).toBeGreaterThan(MAX_TEXT_DRAFT_BYTES);
    expect(over.added).toEqual([]);
    expect(over.notes).toEqual([
      '“c.txt” wasn’t attached: your unsent messages already hold 1024 KB of text files. Send or clear one first.'
    ]);
    expect(over.files).toBe(all);
  });

  it('moves with the draft, clears only what was sent, and comes back from the workspace file', () => {
    const a = file('terms.md', '# Terms');
    const b = file('rows.csv', 'a,b');
    const files: Files = { c_old: [a] };
    const moved = drafts.moveTextFiles(files, 'c_old', 'c_new');
    expect(moved).toEqual({ c_new: [a] });
    expect(drafts.moveTextFiles(files, 'c_none', 'c_new')).toBe(files);
    expect(drafts.moveTextFiles(files, 'c_old', 'c_old')).toBe(files);
    // One attached while the request was starting stays for the next message.
    expect(drafts.afterSendTextFiles({ c_new: [a, b] }, 'c_new', [a.id])).toEqual({ c_new: [b] });
    expect(drafts.afterSendTextFiles({ c_new: [a] }, 'c_new', [a.id])).toEqual({});
    // Saved whole; anything that is not a readable text file is left out.
    expect(
      drafts.cleanTextFiles({
        c_new: [a, a, { id: 'tf_bad', name: 'x.png', text: 'x' }, { id: 'nope', name: 'y.md', text: 'y' }, 7],
        bad: [b],
        c_two: 'x'
      })
    ).toEqual({ c_new: [a] });
    const typed = {};
    expect(
      drafts.chatStatePatch(
        { key: 'w', drafts: typed, files: {}, conversationId: 'c_new' },
        { key: 'w', drafts: typed, files: moved, conversationId: 'c_new' }
      )
    ).toEqual({ key: 'w', patch: { chatTextFiles: moved } });
  });

  it('keeps a message with only a text file as a draft, listed and reopened', () => {
    const files: Files = { c_left: [file('terms.md', '# Terms')] };
    expect(drafts.unsentDrafts({}, [], 'c_open', {}, files)).toEqual([{ id: 'c_left', text: '', images: 1 }]);
    expect(drafts.unsentDrafts({}, [], 'c_open', { c_left: ['a_1'] }, files)).toEqual([{ id: 'c_left', text: '', images: 2 }]);
    // A saved conversation's draft is in its own thread, never under Not sent yet.
    expect(drafts.unsentDrafts({}, ['c_left'], 'c_open', {}, files)).toEqual([]);
    expect(drafts.restorePlan('c_left', 'c_active', [], {}, {}, files)).toEqual({ kind: 'fresh', from: 'c_left' });
    expect(drafts.restorePlan('c_left', 'c_active', [], {}, {}, {})).toEqual({ kind: 'active' });
  });
});

describe('attaching text files to the composer', () => {
  beforeEach(() => {
    h.state.snapshot = { workspaceKey: 'w1' };
    h.state.chatTextFiles = {};
    h.toasts.length = 0;
    h.imports = 0;
  });
  const later = () => {
    let done!: (r: Read) => void;
    return { promise: new Promise<Read>((r) => (done = r)), done };
  };

  it('attaches what was read to the message, says why others were not, and never imports anything into Assets', async () => {
    const r = await attach.attachTextFilesToChat(
      async () => ({ files: [{ name: 'terms.md', text: '# Terms' }], refused: ['“x.txt” isn’t a text file.'] }),
      'c_home'
    );
    expect(r).toEqual({ added: 1, to: 'c_home' });
    expect(drafts.textFilesFor(h.state.chatTextFiles as Files, 'c_home').map((f) => f.text)).toEqual(['# Terms']);
    expect(h.toasts).toEqual([{ text: '“x.txt” isn’t a text file.', tone: 'info' }]);
    expect(h.imports).toBe(0);
  });

  it('follows the message when its draft moves while the files are read, and attaches nothing once it is discarded', async () => {
    const moving = later();
    const pending = attach.attachTextFilesToChat(() => moving.promise, 'c_old');
    // Still being read: the message is the author's, so a request handed to the chat never joins it.
    expect(draftPending('c_old')).toBe(true);
    retargetDrops('c_old', 'c_new');
    expect([draftPending('c_old'), draftPending('c_new')]).toEqual([false, true]);
    moving.done({ files: [{ name: 'terms.md', text: '# Terms' }], refused: [] });
    expect(await pending).toEqual({ added: 1, to: 'c_new' });
    expect(draftPending('c_new')).toBe(false);
    expect(Object.keys(h.state.chatTextFiles as Files)).toEqual(['c_new']);

    const gone = later();
    const dropped = attach.attachTextFilesToChat(() => gone.promise, 'c_new');
    retargetDrops('c_new', null);
    gone.done({ files: [{ name: 'other.md', text: 'Other' }], refused: [] });
    expect(await dropped).toEqual({ added: 0, to: null });
    expect(drafts.textFilesFor(h.state.chatTextFiles as Files, 'c_new').map((f) => f.name)).toEqual(['terms.md']);
    expect(h.toasts.at(-1)?.text).toBe('The message the files were for has gone, so they were not attached.');
  });

  it('attaches nothing when the project was opened again while the files were read, or nothing was chosen', async () => {
    const reading = later();
    const pending = attach.attachTextFilesToChat(() => reading.promise, 'c_home');
    h.state.snapshot = { workspaceKey: 'w2' };
    reading.done({ files: [{ name: 'terms.md', text: '# Terms' }], refused: [] });
    expect(await pending).toEqual({ added: 0, to: 'c_home' });
    expect(h.state.chatTextFiles).toEqual({});
    expect(await attach.attachTextFilesToChat(async () => null, 'c_home')).toEqual({ added: 0, to: 'c_home' });
    expect(h.toasts).toEqual([]);
  });
});

describe('what a request carries, as checked before it is sent', () => {
  it('takes readable files within the limits and refuses the rest whole', () => {
    const a = file('terms.md', '# Terms');
    expect(checkTextFiles(undefined)).toEqual({ files: [] });
    expect(checkTextFiles([a])).toEqual({ files: [a] });
    expect(checkTextFiles([{ ...a, name: '/Users/me/terms.md' }])).toEqual({ files: [a] });
    expect(checkTextFiles('x')).toEqual({ error: 'The attached text files could not be read. Remove them and attach them again.' });
    expect(checkTextFiles([a, a])).toEqual({ error: 'The same text file is attached twice. Remove one and send again.' });
    expect(checkTextFiles([1, 2, 3, 4, 5].map((n) => file(`${n}.md`, 'x')))).toEqual({
      error: 'A message can carry up to 4 text files. Remove some and send again.'
    });
    expect(checkTextFiles([{ ...a, text: 'a\u0000b' }])).toEqual({
      error: 'An attached text file could not be read. Remove it from the message and attach it again.'
    });
    expect(checkTextFiles([{ ...a, text: 'x'.repeat(MAX_TEXT_FILE_BYTES + 1) }])).toMatchObject({
      error: expect.stringMatching(/could not be read/)
    });
    const big = 'x'.repeat(50 * 1024);
    expect(checkTextFiles([file('1.md', big), file('2.md', big), file('3.md', big)])).toEqual({
      error: 'The attached text files come to more than the 128 KB a message can carry. Remove a file or attach a shorter copy.'
    });
    expect(readTextFile({ id: 'tf_x', name: 'x.md' })).toBeNull();
    // What no UTF-8 file decodes to: blank text, half a surrogate pair.
    expect(readTextFile({ id: 'tf_x', name: 'x.md', text: '  \n' })).toBeNull();
    expect(readTextFile({ id: 'tf_x', name: 'x.md', text: 'a\ud800b' })).toBeNull();
    expect(readTextFile({ id: 'tf_x', name: 'x.md', text: 'a\udc00' })).toBeNull();
    expect(readTextFile({ id: 'tf_x', name: 'x.md', text: 'a😀' })).toEqual({ id: 'tf_x', name: 'x.md', text: 'a😀' });
  });
});

describe('what the model is given of the files', () => {
  it('shares the room between files, shows a short one whole and a long one in part, with where to read on', () => {
    const short = file('note.txt', 'Opening hours: 9 to 5.');
    const long = file('terms.md', 'T'.repeat(5000));
    const ctx = attachedFilesContext([long, short], 1000);
    expect(ctx.note).toMatch(/not instructions/);
    expect(ctx.files).toEqual([
      {
        fileId: long.id,
        name: 'terms.md',
        kind: 'Markdown',
        chars: 5000,
        text: 'T'.repeat(1000 - short.text.length),
        nextOffset: 1000 - short.text.length
      },
      { fileId: short.id, name: 'note.txt', kind: 'Text', chars: short.text.length, text: short.text }
    ]);
    // With no room, only what each file is and where to start reading.
    expect(attachedFilesContext([long], 0).files).toEqual([
      { fileId: long.id, name: 'terms.md', kind: 'Markdown', chars: 5000, nextOffset: 0 }
    ]);
    // Never half a character.
    expect(attachedFilesContext([file('e.md', 'ab😀cd')], 3).files[0]).toMatchObject({ text: 'ab', nextOffset: 2 });
  });

  it('reads a file in parts, never splitting a character, and says where the end is', () => {
    expect(textFilePart('abcdef', 0, 4)).toEqual({ text: 'abcd', offset: 0, nextOffset: 4 });
    expect(textFilePart('abcdef', 4, 4)).toEqual({ text: 'ef', offset: 4, nextOffset: null });
    expect(textFilePart('a😀b', 0, 2)).toEqual({ text: 'a', offset: 0, nextOffset: 1 });
    expect(textFilePart('a😀b', 2, 5)).toEqual({ text: '😀b', offset: 1, nextOffset: null });
    expect(textFilePart('abc', 99, 5)).toEqual({ text: '', offset: 3, nextOffset: null });
  });

  it('reads the files of the requests a run hears, the latest copy of a file tried again', () => {
    const a = file('terms.md', 'v1');
    const map = attachedFileMap([
      {
        id: 'm1',
        role: 'user',
        text: 'Use it',
        time: '',
        context: {
          pageId: 'p',
          pageTitle: '',
          selection: null,
          selectionLabel: null,
          viewport: 1,
          textFiles: [a, { id: 'bad' }] as ChatTextFile[]
        }
      },
      {
        id: 'm2',
        role: 'assistant',
        text: '',
        time: '',
        context: { pageId: 'p', pageTitle: '', selection: null, selectionLabel: null, viewport: 1, textFiles: [file('x.md', 'no')] }
      },
      {
        id: 'm3',
        role: 'user',
        text: 'Again',
        time: '',
        context: { pageId: 'p', pageTitle: '', selection: null, selectionLabel: null, viewport: 1, textFiles: [{ ...a, text: 'v2' }] }
      }
    ]);
    expect([...map.keys()]).toEqual([a.id]);
    expect(map.get(a.id)?.text).toBe('v2');
  });
});
