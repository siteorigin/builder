/**
 * What crosses from an inspected page into the app (#3273): its design as readWebsiteDesign bounds it, and a picture's
 * size as jpegSize reads it, both from data the page or the browser could make strange.
 */
import { describe, expect, it } from 'vitest';
import { readWebsiteDesign } from '@shared/website-design';
import { jpegSize } from '../../src/main/website-inspection';

const design = (over: Record<string, unknown> = {}) => ({
  title: 'Kloof',
  page: { width: 1280, height: 900, revealed: 900 },
  colors: { background: '#ffffff', text: '#222222', primary: null, accent: null, links: null, palette: [] },
  fonts: { loaded: [], body: 'Inter', headings: 'Inter' },
  type: { body: null, headings: {} },
  surfaces: [],
  buttons: [],
  ...over
});

describe('a design read from a page (#3273)', () => {
  it('cuts long text and long lists, and keeps numbers finite', () => {
    const d = readWebsiteDesign(
      design({
        title: 'x'.repeat(5000),
        fonts: { loaded: Array.from({ length: 100 }, (_, i) => `Font ${i}`), body: 'Inter', headings: 'Inter' },
        page: { width: 1280, height: 1e308, revealed: Number.NaN }
      })
    )!;
    expect(d.title).toHaveLength(201);
    expect(d.fonts.loaded).toHaveLength(16);
    expect(d.page.height).toBe(0);
    expect(d.page.revealed).toBe(0);
  });

  it('never lets a key change what an object is', () => {
    const raw = JSON.parse(
      '{"title":"Kloof","page":{"width":1280,"height":900,"revealed":900},"colors":{"background":"#ffffff","text":"#222222","primary":null,"accent":null,"links":null,"palette":[]},"fonts":{"loaded":[],"body":"Inter","headings":"Inter"},"type":{"body":null,"headings":{"__proto__":{"polluted":true},"constructor":{"x":1}}},"surfaces":[],"buttons":[]}'
    );
    const d = readWebsiteDesign(raw)!;
    expect(Object.getPrototypeOf(d.type.headings)).toBe(Object.prototype);
    expect((d.type.headings as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.keys(d.type.headings)).toEqual([]);
  });

  it('is none when the page gave back something else', () => {
    expect(readWebsiteDesign(null)).toBeNull();
    expect(readWebsiteDesign(design({ colors: { background: 'red', text: '#222222', palette: [] } }))).toBeNull();
    expect(readWebsiteDesign(design({ surfaces: 'none' }))).toBeNull();
  });
});

describe('a JPEG picture’s size (#3273)', () => {
  const frame = (width: number, height: number, before: number[] = []) =>
    Buffer.from([
      0xff,
      0xd8,
      ...before,
      0xff,
      0xc0,
      0x00,
      0x11,
      0x08,
      height >> 8,
      height & 255,
      width >> 8,
      width & 255,
      0x03,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0
    ]);

  it('reads the first frame header, past the segments before it', () => {
    expect(jpegSize(frame(768, 1558))).toEqual({ width: 768, height: 1558 });
    expect(jpegSize(frame(640, 480, [0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46]))).toEqual({ width: 640, height: 480 });
  });

  it('is none for a picture with no size, a frame header after its data, or segments that run short', () => {
    expect(jpegSize(frame(0, 480))).toBeNull();
    expect(jpegSize(frame(640, 0))).toBeNull();
    expect(jpegSize(frame(640, 480, [0xff, 0xda, 0x00, 0x04, 0x00, 0x00]))).toBeNull();
    expect(jpegSize(frame(640, 480, [0xff, 0xe0, 0x00, 0x01]))).toBeNull();
    // Its end, then a frame header after it.
    expect(jpegSize(frame(640, 480, [0xff, 0xd9]))).toBeNull();
    // A frame header that says it runs past the end of the data.
    expect(jpegSize(Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x40, 0x00, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03, 0, 0, 0, 0]))).toBeNull();
    expect(jpegSize(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
  });
});
