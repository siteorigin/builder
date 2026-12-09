/**
 * The editor follows the theme catalogue for the window's life (#5060): an empty one is adopted like any other, every
 * change after the first answer too, and a change that lands while the first answer is on its way is never undone by
 * that older answer, nor by its failure.
 */
import { describe, expect, it } from 'vitest';
import type { PackCatalogue } from '@shared/api';
import { followCatalogue } from '../../src/renderer/src/lib/follow-catalogue';

const catalogue = (...ids: string[]): PackCatalogue =>
  ({ packs: ids.map((id) => ({ id })), refused: [], userDir: '/themes', devDirs: [] }) as unknown as PackCatalogue;

/** A main process whose first answer the test gives, and whose changes it sends. */
function source() {
  let answer!: { resolve: (c: PackCatalogue) => void; reject: (e: unknown) => void };
  const listeners = new Set<(c: PackCatalogue) => void>();
  return {
    current: () => new Promise<PackCatalogue>((resolve, reject) => (answer = { resolve, reject })),
    changed: (cb: (c: PackCatalogue) => void) => (listeners.add(cb), () => void listeners.delete(cb)),
    answer: () => answer,
    send: (c: PackCatalogue) => listeners.forEach((cb) => cb(c)),
    listening: () => listeners.size
  };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('following the theme catalogue (#5060)', () => {
  it('adopts an empty first catalogue, then the first theme installed and the last removed', async () => {
    const s = source();
    const seen: string[][] = [];
    followCatalogue(
      s,
      (c) => seen.push(c.packs.map((p) => p.id)),
      () => seen.push(['failed'])
    );
    s.answer().resolve(catalogue());
    await settle();
    s.send(catalogue('studio'));
    s.send(catalogue());
    expect(seen).toEqual([[], ['studio'], []]);
  });

  it('keeps a change that lands before the first answer, over that older answer', async () => {
    const s = source();
    const seen: string[][] = [];
    followCatalogue(
      s,
      (c) => seen.push(c.packs.map((p) => p.id)),
      () => seen.push(['failed'])
    );
    s.send(catalogue('studio'));
    s.answer().resolve(catalogue());
    await settle();
    expect(seen).toEqual([['studio']]);
  });

  it('says the first answer failed only when no catalogue came since', async () => {
    const s = source();
    const failures: unknown[] = [];
    followCatalogue(
      s,
      () => undefined,
      (e) => failures.push(e)
    );
    s.answer().reject(new Error('No handler'));
    await settle();
    expect(failures).toEqual([new Error('No handler')]);

    const t = source();
    const late: unknown[] = [];
    followCatalogue(
      t,
      () => undefined,
      (e) => late.push(e)
    );
    t.send(catalogue());
    t.answer().reject(new Error('No handler'));
    await settle();
    expect(late).toEqual([]);
  });

  it('stops listening, and adopts nothing more, once stopped', async () => {
    const s = source();
    const seen: string[][] = [];
    const stop = followCatalogue(
      s,
      (c) => seen.push(c.packs.map((p) => p.id)),
      () => undefined
    );
    stop();
    expect(s.listening()).toBe(0);
    s.answer().resolve(catalogue('studio'));
    await settle();
    expect(seen).toEqual([]);
  });
});
