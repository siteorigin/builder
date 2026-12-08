/**
 * What a paste into Assets brings (#4641): pictures and copied files, or the web addresses of pictures, and a clear
 * refusal for anything else. Pastes in a text field stay the field's.
 */
import { describe, expect, it } from 'vitest';
import { MAX_PASTED_BYTES } from '../../src/main/pasted-images';
import { editsText, MAX_ASSETS_PASTE, MAX_PASTE_BYTES, readAssetsPaste } from '../../src/renderer/src/lib/assets-paste';

interface F {
  type: string;
  path?: string;
  size?: number;
}
const clip = (o: { files?: F[]; items?: F[]; text?: string; uris?: string }) => ({
  files: o.files ?? [],
  items: (o.items ?? []).map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f })),
  getData: (format: string) => (format === 'text/plain' ? (o.text ?? '') : format === 'text/uri-list' ? (o.uris ?? '') : '')
});
const read = (o: Parameters<typeof clip>[0]) => readAssetsPaste(clip(o), (f: F) => f.path ?? '');

describe('a paste into Assets (#4641)', () => {
  it('takes pictures with no file of their own, and copied files by their path', () => {
    const shot = { type: 'image/png' };
    expect(read({ files: [shot] })).toEqual({ kind: 'files', files: [{ file: shot, path: '' }] });
    // An image copied from a browser comes with its page's text: the picture is what is pasted.
    expect(read({ files: [shot], text: 'https://example.com/page' })).toMatchObject({ kind: 'files' });
    // Some pictures come only as clipboard items.
    expect(read({ items: [shot] })).toEqual({ kind: 'files', files: [{ file: shot, path: '' }] });
    // A picture copied in the file manager goes to the importer where it is, as a dropped one does.
    const heic = { type: 'image/heic', path: '/Users/a/photo.heic' };
    expect(read({ files: [heic, shot] })).toEqual({
      kind: 'files',
      files: [
        { file: heic, path: '/Users/a/photo.heic' },
        { file: shot, path: '' }
      ]
    });
  });

  it('knows a copied picture the system gives no type by its extension (#4641)', () => {
    const heic = { type: '', path: '/Users/a/IMG_1.HEIC' };
    expect(read({ files: [heic] })).toEqual({ kind: 'files', files: [{ file: heic, path: '/Users/a/IMG_1.HEIC' }] });
    expect(read({ files: [{ type: '', path: '/Users/a/notes.txt' }] })).toMatchObject({ kind: 'problem' });
    // With no file, a picture of no known type is no picture.
    expect(read({ files: [{ type: '' }] })).toMatchObject({ kind: 'problem' });
  });

  it('refuses what has no file and is no picture the importer is given, adding nothing', () => {
    expect(read({ files: [{ type: 'image/tiff' }] })).toEqual({ kind: 'problem', message: expect.stringMatching(/Only PNG, JPEG/) });
    expect(read({ items: [{ type: 'application/octet-stream' }] })).toEqual({
      kind: 'problem',
      message: expect.stringMatching(/Only images can be pasted into Assets/)
    });
    // A copied document is no picture either, even with a file of its own, and nothing else in the paste is taken.
    expect(read({ files: [{ type: 'application/pdf', path: '/Users/a/menu.pdf' }, { type: 'image/png' }] })).toEqual({
      kind: 'problem',
      message: expect.stringMatching(/Only images can be pasted into Assets/)
    });
    // Larger than the importer reads, it is refused before its bytes are; a copied file is the importer's to judge.
    expect(read({ files: [{ type: 'image/png', size: MAX_PASTE_BYTES + 1 }] })).toEqual({
      kind: 'problem',
      message: expect.stringMatching(/larger than 64 MB/)
    });
    expect(read({ files: [{ type: 'image/png', size: MAX_PASTE_BYTES + 1, path: '/a/big.png' }] })).toMatchObject({ kind: 'files' });
    expect(read({ files: [{ type: 'image/png', size: MAX_PASTE_BYTES }] })).toMatchObject({ kind: 'files' });
    expect(read({ files: [{ type: 'image/avif' }] })).toMatchObject({ kind: 'files' });
    expect(read({})).toEqual({ kind: 'problem', message: expect.stringMatching(/no image to paste/) });
    expect(read({ text: '   \n' })).toMatchObject({ kind: 'problem' });
  });

  it('refuses no picture the main process would write', () => {
    expect(MAX_PASTE_BYTES).toBe(MAX_PASTED_BYTES);
  });

  it('takes up to twenty at once', () => {
    const files = (n: number) => Array.from({ length: n }, () => ({ type: 'image/png' }));
    expect(MAX_ASSETS_PASTE).toBe(20);
    expect(read({ files: files(20) })).toMatchObject({ kind: 'files' });
    expect(read({ files: files(21) })).toEqual({
      kind: 'problem',
      message: expect.stringMatching(/Paste up to 20 images at a time\. 21 were/)
    });
    const urls = (n: number) => Array.from({ length: n }, (_, i) => `https://example.com/${i}.png`).join('\n');
    expect(read({ text: urls(20) })).toMatchObject({ kind: 'urls' });
    expect(read({ text: urls(21) })).toEqual({ kind: 'problem', message: expect.stringMatching(/Paste up to 20 addresses/) });
  });

  it('takes web addresses one a line, each once, and nothing else as text', () => {
    expect(read({ text: ' https://example.com/a.png \r\nhttp://cdn.example.com/b.jpg\n\nhttps://example.com/a.png' })).toEqual({
      kind: 'urls',
      urls: ['https://example.com/a.png', 'http://cdn.example.com/b.jpg']
    });
    for (const text of ['hello', 'example.com/a.png', 'https://example.com/a.png and more', 'https://example.com/a.png\nhello'])
      expect(read({ text })).toEqual({ kind: 'problem', message: expect.stringMatching(/Only images, and the web addresses of images/) });
    // Only an address written out in full, with nothing around it.
    for (const text of ['https:example.com/a.png', 'https://example.com/a.png>', '<https://example.com/a.png>'])
      expect(read({ text })).toMatchObject({ kind: 'problem' });
    // A link given only as a URI list, its comments left out.
    expect(read({ uris: '# copied\r\nhttps://example.com/u.png\r\n' })).toEqual({ kind: 'urls', urls: ['https://example.com/u.png'] });
    // Counted once each, so twenty-one lines naming twenty addresses are taken.
    const twenty = Array.from({ length: 20 }, (_, i) => `https://example.com/${i}.png`);
    expect(read({ text: [...twenty, twenty[0]].join('\n') })).toEqual({ kind: 'urls', urls: twenty });
    for (const text of ['file:///Users/a/b.png', 'ftp://example.com/a.png', 'javascript:alert(1)', 'ws://example.com/a.png'])
      expect(read({ text })).toEqual({ kind: 'problem', message: expect.stringMatching(/starting with https:\/\/ or http:\/\//) });
  });
});

describe('a paste that edits text stays the field’s (#4641)', () => {
  const at = (tag: string, attrs: Record<string, string> = {}) => {
    const el = { tagName: tag.toUpperCase(), type: attrs.type ?? 'text', attrs, closest: (s: string) => (matches(el, s) ? el : null) };
    return el;
  };
  const matches = (el: { tagName: string; attrs: Record<string, string> }, s: string) =>
    /input|textarea|select/.test(el.tagName.toLowerCase()) && s.includes(el.tagName.toLowerCase())
      ? true
      : 'contenteditable' in el.attrs && el.attrs.contenteditable !== 'false';
  it('tells a text field from the rest of the panel', () => {
    expect(editsText(at('input') as never)).toBe(true);
    expect(editsText(at('input', { type: 'search' }) as never)).toBe(true);
    expect(editsText(at('textarea') as never)).toBe(true);
    expect(editsText(at('div', { contenteditable: 'true' }) as never)).toBe(true);
    expect(editsText(at('input', { type: 'checkbox' }) as never)).toBe(false);
    expect(editsText(at('button') as never)).toBe(false);
    expect(editsText(at('div', { contenteditable: 'false' }) as never)).toBe(false);
    expect(editsText(at('select') as never)).toBe(true);
    expect(editsText(null)).toBe(false);
  });
});
