/**
 * How each platform's share card (#705) lays out a link: which pictures it crops, shrinks to a thumbnail or leaves
 * out, and how many lines of title and description it keeps.
 */
import { describe, expect, it } from 'vitest';
import {
  cropWarning,
  faviconWarning,
  fitWithin,
  pictureWarning,
  SHARE_PLATFORMS,
  shareCardLayout
} from '../../src/renderer/src/lib/share-card-layout';

const size = (width?: number, height?: number) => ({ width, height });
const slot = (platform: Parameters<typeof shareCardLayout>[0], width?: number, height?: number) =>
  shareCardLayout(platform, size(width, height)).image;

describe('shareCardLayout', () => {
  it('covers a social feed, X, LinkedIn, a message thread and a team chat', () => {
    expect(SHARE_PLATFORMS.map((p) => p.id)).toEqual(['feed', 'x', 'linkedin', 'messages', 'chat']);
  });

  it('keeps each platform’s lines of title and description, with a picture or without', () => {
    const lines = (picture: { width: number; height: number } | null) =>
      SHARE_PLATFORMS.map((p) => shareCardLayout(p.id, picture)).map((l) => [l.width, l.titleLines, l.descriptionLines]);
    expect(lines(size(1200, 630) as { width: number; height: number })).toEqual([
      [500, 2, 1],
      [500, 1, 0],
      [500, 2, 0],
      [280, 2, 2],
      [380, 2, 3]
    ]);
    // Without a picture X asks for its small card, which has a description.
    expect(lines(null)).toEqual([
      [500, 2, 1],
      [500, 1, 2],
      [500, 2, 0],
      [280, 2, 2],
      [380, 2, 3]
    ]);
  });

  it('centre-crops a large picture to each platform’s own shape', () => {
    // A tall picture: the wide slots crop most of it away.
    for (const [platform, ratio] of [
      ['feed', 1.91],
      ['x', 2],
      ['linkedin', 1.91],
      ['messages', 1.91]
    ] as const) {
      const box = slot(platform, 1200, 1600)!;
      expect(box).toMatchObject({ at: 'top', fit: 'cover', width: shareCardLayout(platform, null).width });
      expect(box.width / box.height!).toBeCloseTo(ratio, 5);
    }
  });

  it('shrinks a feed’s picture to a thumbnail under 600 × 315, and leaves it out under 200 either way', () => {
    expect(slot('feed', 600, 315)).toMatchObject({ at: 'top' });
    for (const [w, h] of [
      [599, 315],
      [600, 314],
      [200, 200]
    ]) {
      expect(slot('feed', w, h), `${w} × ${h}`).toMatchObject({ at: 'side', width: 100, height: 100, fit: 'cover' });
      expect(shareCardLayout('feed', size(w, h)).note).toMatch(/small thumbnail/);
    }
    for (const [w, h] of [
      [199, 900],
      [900, 199]
    ]) {
      expect(slot('feed', w, h), `${w} × ${h}`).toBeNull();
      expect(shareCardLayout('feed', size(w, h)).note).toMatch(/leaves the picture out/);
    }
  });

  it('gives X the large card for any picture, warning of one under its minimum, and a square placeholder without', () => {
    expect(shareCardLayout('x', size(300, 157))).toMatchObject({
      overlay: true,
      host: 'outside',
      note: 'With a large picture, X shows no description.'
    });
    // Under it, the card is laid out the same, as the exported page still asks for it.
    for (const [w, h] of [
      [299, 157],
      [300, 156]
    ]) {
      expect(shareCardLayout('x', size(w, h)), `${w} × ${h}`).toMatchObject({
        overlay: true,
        descriptionLines: 0,
        image: { at: 'top', width: 500, height: 250 }
      });
      expect(shareCardLayout('x', size(w, h)).note, `${w} × ${h}`).toMatch(/may leave the picture out/);
    }
    expect(shareCardLayout('x', null)).toMatchObject({ overlay: false, image: { at: 'side', width: 96, height: 96 }, note: null });
  });

  it('shrinks a message’s picture to a thumbnail under 300 wide, and leaves it out under 100', () => {
    expect(slot('messages', 300, 100)).toMatchObject({ at: 'top' });
    expect(slot('messages', 299, 100)).toMatchObject({ at: 'side', width: 64, height: 64, fit: 'cover' });
    expect(shareCardLayout('messages', size(299, 100)).note).toMatch(/Under 300 pixels wide/);
    expect(shareCardLayout('messages', size(99, 900)).note).toMatch(/leaves the picture out/);
    expect(slot('messages', 100, 100)).toMatchObject({ at: 'side' });
    expect(slot('messages', 99, 900)).toBeNull();
    expect(slot('messages', 900, 99)).toBeNull();
  });

  it('doubts a message’s large picture wider than 4:1, or over 600 KB', () => {
    expect(slot('messages', 1200, 300)).toMatchObject({ at: 'top' });
    expect(slot('messages', 1201, 300)).toMatchObject({ at: 'side', width: 64, height: 64 });
    expect(shareCardLayout('messages', size(1201, 300)).note).toMatch(/four times as wide/);
    // The limit is on width alone: a tall picture is cropped like any other.
    expect(slot('messages', 300, 1500)).toMatchObject({ at: 'top' });
    expect(shareCardLayout('messages', { ...size(1200, 630), bytes: 600_000 }).note).toBeNull();
    expect(shareCardLayout('messages', { ...size(1200, 630), bytes: 600_001 })).toMatchObject({
      image: { at: 'top' },
      note: expect.stringMatching(/Over 600 KB/)
    });
  });

  it('shows a chat’s picture whole under the text, shrunk to fit and never grown', () => {
    expect(slot('chat', 1200, 630)).toMatchObject({ at: 'below', fit: 'whole', width: 360, height: 189 });
    expect(slot('chat', 1000, 2000)).toMatchObject({ width: 250, height: 500 });
    expect(slot('chat', 120, 80)).toMatchObject({ width: 120, height: 80 });
    const panorama = slot('chat', 4000, 500)!;
    expect(panorama.width).toBe(360);
    expect(panorama.height).toBeCloseTo(45, 5);
  });

  it('takes an unmeasured picture as one it can’t call large', () => {
    for (const unknown of [size(), size(1200), size(0, 0), size(NaN, 630)]) {
      expect(slot('feed', unknown.width, unknown.height)).toMatchObject({ at: 'side' });
      expect(slot('chat', unknown.width, unknown.height)).toMatchObject({ at: 'below', width: 360, height: null, maxHeight: 500 });
    }
    expect(slot('messages')).toMatchObject({ at: 'side' });
    for (const platform of ['feed', 'messages'] as const) expect(shareCardLayout(platform, size()).note).toMatch(/size isn’t known/);
    expect(slot('messages', 1200)).toMatchObject({ at: 'top' });
    expect(shareCardLayout('x', size()).note).toBe('With a large picture, X shows no description.');
  });

  it('has no picture slot without a picture, X’s placeholder aside', () => {
    for (const platform of ['feed', 'linkedin', 'messages', 'chat'] as const) expect(shareCardLayout(platform, null).image).toBeNull();
  });
});

describe('fitWithin', () => {
  it('keeps the shape and respects both bounds', () => {
    expect(fitWithin(720, 720, 360, 500)).toEqual({ width: 360, height: 360 });
    expect(fitWithin(200, 100, 360, 500)).toEqual({ width: 200, height: 100 });
    expect(fitWithin(100, 1000, 360, 500)).toEqual({ width: 50, height: 500 });
  });
});

describe('pictureWarning', () => {
  it('says when the shared page’s file is gone, or is one cards can’t show', () => {
    expect(pictureWarning({ mime: 'image/png' }, false)).toBeNull();
    expect(pictureWarning(undefined, true)).toBeNull();
    expect(pictureWarning({ mime: 'image/png' }, true)).toBe('Its file is missing from the project.');
    expect(pictureWarning({ mime: 'image/svg+xml' }, false)).toMatch(/SVG/);
  });
});

describe('LinkedIn’s card (#2166)', () => {
  it('shows a picture 401 pixels wide or more across the top, landscape, and a narrower one beside the title', () => {
    expect(SHARE_PLATFORMS.map((p) => p.name)).toContain('LinkedIn');
    expect(shareCardLayout('linkedin', size(401, 600))).toMatchObject({
      image: { at: 'top', fit: 'cover', width: 500, height: 500 / 1.91 },
      note: 'A published post may show the picture as a small thumbnail.'
    });
    expect(shareCardLayout('linkedin', size(400, 600))).toMatchObject({
      image: { at: 'side', width: 96, height: 96 },
      note: 'Under 401 pixels wide, LinkedIn shows the picture as a small thumbnail.'
    });
    expect(shareCardLayout('linkedin', size())).toMatchObject({
      image: { at: 'side', width: 96, height: 96 },
      note: expect.stringMatching(/size isn’t known/)
    });
    // The width alone decides.
    expect(slot('linkedin', 401)).toMatchObject({ at: 'top' });
    expect(shareCardLayout('linkedin', null)).toMatchObject({ image: null, note: null, titleLines: 2, descriptionLines: 0, host: 'below' });
  });
});

describe('cropWarning (#2166)', () => {
  const crop = (width?: number, height?: number, mime = 'image/jpeg') => cropWarning({ mime, ...size(width, height) }, false);

  it('says a portrait, square or nearly square picture loses its top and bottom in a landscape card', () => {
    for (const [w, h] of [
      [600, 800],
      [1080, 1350],
      [800, 800],
      [1200, 900],
      [1500, 1000],
      [1719, 1000]
    ])
      expect(crop(w, h), `${w} × ${h}`).toBe('Landscape link cards may crop the top and bottom of this image.');
  });

  it('says nothing of a landscape picture that loses under a tenth of its height', () => {
    for (const [w, h] of [
      [1200, 630],
      [1200, 627],
      [1920, 1080],
      [1720, 1000],
      [2400, 800]
    ])
      expect(crop(w, h), `${w} × ${h}`).toBeNull();
  });

  it('says nothing where the size isn’t known, or where no card can show the picture', () => {
    expect(crop(undefined, 800)).toBeNull();
    expect(crop(600, undefined)).toBeNull();
    // A side of zero or no number is no measurement.
    for (const [w, h] of [
      [0, 800],
      [-600, 800],
      [600, Infinity]
    ])
      expect(crop(w, h), `${w} × ${h}`).toBeNull();
    expect(crop(600, 800, 'image/svg+xml')).toBeNull();
    expect(cropWarning({ mime: 'image/jpeg', ...size(600, 800) }, true)).toBeNull();
    expect(cropWarning(undefined, false)).toBeNull();
  });
});

describe('faviconWarning (#4116)', () => {
  const fav = (width?: number, height?: number, mime = 'image/png') => faviconWarning({ mime, ...size(width, height) });
  const SHAPE = 'It will be shrunk to fit a square, with empty space around it. A square picture works best.';
  const BLURRY = 'It is smaller than 48 × 48 pixels and will look blurry.';

  it('says a noticeably wide or tall picture is shrunk to fit a square', () => {
    for (const [w, h] of [
      [1200, 630],
      [300, 600],
      [512, 400],
      [1000, 800]
    ])
      expect(fav(w, h), `${w} × ${h}`).toBe(SHAPE);
  });

  it('says a square picture under 48 pixels will look blurry', () => {
    for (const [w, h] of [
      [32, 32],
      [16, 16],
      [47, 47]
    ])
      expect(fav(w, h), `${w} × ${h}`).toBe(BLURRY);
    // Both notes show when both apply.
    expect(fav(40, 20)).toBe(`${SHAPE} ${BLURRY}`);
    // A picture whose original is gone is left to the field's Missing status.
    expect(faviconWarning({ mime: 'image/png', ...size(32, 32) }, true)).toBeNull();
  });

  it('says nothing of a good square picture, an SVG, or a picture of unknown size', () => {
    for (const [w, h] of [
      [48, 48],
      [512, 512],
      [512, 500]
    ])
      expect(fav(w, h), `${w} × ${h}`).toBeNull();
    expect(fav(1200, 630, 'image/svg+xml')).toBeNull();
    expect(fav(16, 16, 'image/svg+xml')).toBeNull();
    expect(fav(undefined, 512)).toBeNull();
    expect(fav(512, undefined)).toBeNull();
    expect(fav(0, 0)).toBeNull();
    expect(faviconWarning(undefined)).toBeNull();
  });
});
