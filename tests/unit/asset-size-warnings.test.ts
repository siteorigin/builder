/**
 * The large-file warnings Project health and a website export give (#2173): each names its asset so Health can open it
 * in Assets, calls a font a font, says nothing of a download, and counts megabytes as Assets and the Inspector do.
 */
import { describe, expect, it } from 'vitest';
import type { AssetRecord } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { validateState } from '@pipeline/validate';
import { assetSizeWarnings } from '../../src/main/export';

const asset = (id: string, name: string, kind: AssetRecord['kind'], mime: string, bytes: number) =>
  ({ id, name, kind, file: `static/assets/${id}`, mime, bytes, hash: id, createdAt: '2026-01-01T00:00:00.000Z' }) as AssetRecord;

const site = () => {
  const s = structuredClone(createStarterState('business', 'Riverside Studio', false));
  for (const id of Object.keys(s.assets.assets)) delete s.assets.assets[id];
  s.assets.assets.a_photo = asset('a_photo', 'Harbour', 'image', 'image/jpeg', 2_100_000);
  s.assets.assets.a_clip = asset('a_clip', 'Tour', 'video', 'video/mp4', 11_200_000);
  s.assets.assets.a_face = asset('a_face', 'Brand face', 'font', 'font/ttf', 2_100_000);
  s.assets.assets.a_pdf = asset('a_pdf', 'Brochure', 'document', 'application/pdf', 2_100_000);
  return s;
};

const MESSAGES = [
  'Harbour is 2.0 MB. Consider a smaller image for faster pages.',
  'Tour is 10.7 MB. Consider a shorter clip, or one exported at a lower quality or size, so it starts playing sooner.',
  'Brand face is 2.0 MB. Consider a smaller font file, such as a WOFF2 subset with only the characters the site uses, for faster pages.'
];

describe('large library files (#2173)', () => {
  it('each warn in Project health on their own asset, in the words for their kind, and a download not at all', () => {
    const found = validateState(site()).filter((d) => d.code === 'ASSET_LARGE');
    expect(found.map((d) => ({ severity: d.severity, message: d.message, owner: d.owner }))).toEqual(
      ['a_photo', 'a_clip', 'a_face'].map((id, i) => ({ severity: 'warning', message: MESSAGES[i], owner: { kind: 'asset', id } }))
    );
  });

  it('read the same among a website export’s notes', () => {
    expect(assetSizeWarnings(site(), [], new Set())).toEqual(MESSAGES);
  });
});
