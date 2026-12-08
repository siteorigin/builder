/**
 * Assets finds a file by every word of a search, case and accents aside, wherever each word is, narrows pictures by
 * kind, and records at import whether a picture moves (#4638).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateOperation } from '@shared/ops';
import { inImageFormat, matchesSearch, searchTerms } from '@shared/asset-search';
import type { AssetRecord } from '@shared/types';
import { importAsset } from '../../src/main/project/assets';
import { isAnimatedImage } from '../../src/main/project/media';

const asset = (more: Partial<AssetRecord> = {}): AssetRecord => ({
  id: 'a_1',
  name: 'Crème brûlée',
  file: 'static/assets/creme-brulee-1a2b3c4d.jpg',
  originalName: 'IMG_4821.HEIC',
  mime: 'image/jpeg',
  description: 'Shot at the Zürich café',
  altSuggestion: 'A dessert in a ramekin',
  bytes: 10,
  hash: 'h',
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...more
});
const finds = (q: string, a = asset(), also = '') => matchesSearch(a, searchTerms(q), also);

describe('asset search', () => {
  it('finds every word, in any order, across the name, file name, format, note and alt text', () => {
    for (const q of ['creme', 'CRÈME BRÛLÉE', 'brulee creme', 'img_4821', 'heic', 'jpeg', 'jpg', 'zurich ramekin', 'cafe  creme'])
      expect(finds(q), q).toBe(true);
    // Typed with combining accents, as macOS file names often are.
    expect(finds('crème')).toBe(true);
    expect(finds('creme png')).toBe(false);
    // A word never runs from one field into the next.
    expect(finds('bruleeimg')).toBe(false);
  });

  it('searches the stored name of a file that came from no disk, and what a list also shows', () => {
    const copy = asset({ originalName: undefined, name: 'Hero' });
    expect(finds('creme-brulee', copy)).toBe(true);
    expect(finds('hero a_77', copy, 'a_77')).toBe(true);
  });

  it('reads a changed record afresh, and takes a search of spaces as none', () => {
    const a = asset();
    expect(finds('flan', a)).toBe(false);
    expect(finds('flan', { ...a, name: 'Flan' })).toBe(true);
    expect(searchTerms('   ')).toEqual([]);
    expect(finds('   ', a)).toBe(true);
  });

  it('files each picture as a photo, a vector or animated', () => {
    const photo = asset();
    const vector = asset({ mime: 'image/svg+xml' });
    const moving = asset({ mime: 'image/gif', animated: true });
    const list = [photo, vector, moving];
    expect(list.filter((a) => inImageFormat(a, 'all'))).toEqual(list);
    expect(list.filter((a) => inImageFormat(a, 'photos'))).toEqual([photo]);
    expect(list.filter((a) => inImageFormat(a, 'vectors'))).toEqual([vector]);
    expect(list.filter((a) => inImageFormat(a, 'animated'))).toEqual([moving]);
  });
});

describe('whether a picture moves', () => {
  const dir = mkdtempSync(join(tmpdir(), 'asset-animated-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  /** A picture of `frames` flat frames, each its own colour so the encoder keeps them apart. */
  const picture = (frames: number, format: 'gif' | 'webp') => {
    const pixels = Buffer.alloc(4 * 4 * 3 * frames);
    for (let f = 0; f < frames; f++) pixels.fill(40 + f * 90, f * 48, (f + 1) * 48);
    return sharp(pixels, { raw: { width: 4, height: 4 * frames, channels: 3, ...(frames > 1 ? { pageHeight: 4 } : {}) } })
      .toFormat(format)
      .toBuffer();
  };

  it('reads GIF and WebP frames, and calls a still a still', async () => {
    for (const format of ['gif', 'webp'] as const) {
      expect(isAnimatedImage(await picture(2, format), `image/${format}`), format).toBe(true);
      expect(isAnimatedImage(await picture(1, format), `image/${format}`), format).toBe(false);
    }
    expect(isAnimatedImage(Buffer.from('GIF89a'), 'image/gif')).toBe(false);
    expect(isAnimatedImage(Buffer.from('<svg><animate/></svg>'), 'image/svg+xml')).toBe(false);
  });

  it('records it on import and drops it when a still file takes the place', async () => {
    const source = join(dir, 'spinner.gif');
    writeFileSync(source, await picture(2, 'gif'));
    mkdirSync(join(dir, 'project'));
    const { record } = await importAsset(join(dir, 'project'), source, []);
    expect(record.animated).toBe(true);
    const add = { type: 'asset.add' as const, asset: record };
    expect(validateOperation(add)).toMatchObject({ ok: true });
    const state = applyOperations(createStarterState('blank', 'Moves', false), [add]).state;
    expect(state.assets.assets[record.id].animated).toBe(true);
    const still = { file: 'static/assets/still-00000000.png', mime: 'image/png' as const, bytes: 5, hash: 'x' };
    const next = applyOperations(state, [{ type: 'asset.relink', assetId: record.id, ...still }]).state;
    expect(next.assets.assets[record.id].animated).toBeUndefined();
    const again = applyOperations(next, [{ type: 'asset.relink', assetId: record.id, ...still, animated: true }]).state;
    expect(again.assets.assets[record.id].animated).toBe(true);
  });
});
