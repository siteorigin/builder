/**
 * What a picker shows for a catalogue cover (#5062, renderer/src/lib/catalogue-image-shown.ts): an answer only for exactly
 * the ask it answers, so a retry, or a digest asked for again, never draws a blob URL the hook has revoked.
 */
import { describe, expect, it } from 'vitest';
import { catalogueImageShown } from '../../src/renderer/src/lib/catalogue-image-shown';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const ready = { sha256: A, attempt: 0, image: { state: 'ready' as const, url: 'blob:app://editor/1' } };

describe('a catalogue cover in a picker', () => {
  it('shows the answer to exactly the ask made', () => {
    expect(catalogueImageShown(ready, A, 0)).toEqual({ state: 'ready', url: 'blob:app://editor/1' });
    expect(catalogueImageShown({ ...ready, image: { state: 'offline', reason: 'Offline.' } }, A, 0)).toEqual({
      state: 'offline',
      reason: 'Offline.'
    });
    expect(catalogueImageShown({ ...ready, image: { state: 'failed', reason: 'No.' } }, A, 0)).toEqual({ state: 'failed', reason: 'No.' });
  });

  it('is loading, and drops the old URL, from the render that retries', () => {
    expect(catalogueImageShown(ready, A, 1)).toEqual({ state: 'loading' });
  });

  it('is loading while another digest is asked for, and before any answer', () => {
    expect(catalogueImageShown(ready, B, 0)).toEqual({ state: 'loading' });
    expect(catalogueImageShown(null, A, 0)).toEqual({ state: 'loading' });
  });

  it('says there is no picture when none is listed', () => {
    expect(catalogueImageShown(ready, null, 0)).toEqual({ state: 'failed', reason: 'The theme catalog lists no picture for this.' });
  });
});
