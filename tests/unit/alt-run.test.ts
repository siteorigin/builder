import { describe, expect, it } from 'vitest';
import type { DescribeImageRequest, DescribeImageResult } from '@shared/api';
import type { AssetRecord } from '@shared/types';
import { CANCELED_MESSAGE, createAltRunner, undescribedImages } from '../../src/renderer/src/lib/alt-run';

/**
 * Issue #4266: one run writes alt text with AI for many library images, one after another with the model the author
 * was told of, keeps what is done when cancelled, lists what couldn't be described to retry, and leaves an image
 * described, removed or replaced meanwhile as the author has it. Its review makes one edit of what was accepted.
 */

const image = (id: string, extra: Partial<AssetRecord> = {}): AssetRecord => ({
  id,
  name: id,
  file: `static/assets/${id}.jpg`,
  mime: 'image/jpeg',
  bytes: 10,
  hash: `hash-${id}`,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...extra
});

const CHOICE = { provider: 'anthropic' as const, model: 'claude-haiku-5-5' };
const alt = (text: string): DescribeImageResult => ({
  ok: true,
  description: { kind: 'alt', text },
  by: { provider: 'anthropic', model: 'claude-haiku-5-5' }
});

/** A runner over a library the test changes, whose describer answers when the test says. */
function harness(ids: string[]) {
  const assets: Record<string, AssetRecord> = Object.fromEntries(ids.map((id) => [id, image(id)]));
  let opening: string | null = 'w1';
  const requests: DescribeImageRequest[] = [];
  const cancels: string[] = [];
  const pending: Array<(r: DescribeImageResult) => void> = [];
  let n = 0;
  const runner = createAltRunner({
    describe: (r) =>
      new Promise((resolve) => {
        requests.push(r);
        pending.push(resolve);
      }),
    cancel: (id) => {
      cancels.push(id);
      pending.shift()?.({ ok: false, reason: 'cancelled', message: 'Canceled' });
    },
    now: () => ({ opening, assets }),
    newId: () => `id${++n}`
  });
  const flush = () => new Promise((r) => setTimeout(r, 0));
  /** Answer the request under way, and let the run go on to the next. */
  const answer = async (r: DescribeImageResult) => {
    pending.shift()!(r);
    await flush();
  };
  const states = () => runner.run?.rows.map((r) => [r.assetId, r.state.kind]);
  return { runner, assets, requests, cancels, answer, states, flush, setOpening: (o: string | null) => (opening = o) };
}

describe('a run that writes alt text for many images (#4266)', () => {
  it('describes each image in turn with the named model, and keeps going to the end', async () => {
    const h = harness(['a', 'b', 'c']);
    expect(h.runner.start('w1', ['a', 'b', 'c'], CHOICE)).toBe(true);
    await h.flush();
    // One at a time, each kept to the provider the author was told of.
    expect(h.requests).toEqual([{ requestId: 'id2', opening: 'w1', assetId: 'a', route: CHOICE }]);
    expect(h.states()).toEqual([
      ['a', 'working'],
      ['b', 'queued'],
      ['c', 'queued']
    ]);
    await h.answer(alt('A red door'));
    await h.answer({ ok: true, description: { kind: 'decorative' }, by: CHOICE });
    await h.answer({ ok: false, reason: 'image', message: 'This image’s file can’t be read as a picture, so it wasn’t described.' });
    expect(h.states()).toEqual([
      ['a', 'alt'],
      ['b', 'decorative'],
      ['c', 'failed']
    ]);
    expect(h.runner.run?.running).toBe(false);
    // Every image went to the model named, never another.
    expect(h.requests.map((r) => r.route)).toEqual([CHOICE, CHOICE, CHOICE]);
    expect(h.runner.run?.rows[0].state).toEqual({ kind: 'alt', text: 'A red door', draft: 'A red door', decision: null });
    expect(h.runner.run?.rows[2].state).toMatchObject({ message: expect.stringContaining('can’t be read') });
  });

  it('stops at once when cancelled, keeping what is done and listing the rest to retry', async () => {
    const h = harness(['a', 'b', 'c']);
    h.runner.start('w1', ['a', 'b', 'c'], CHOICE);
    await h.flush();
    await h.answer(alt('A red door'));
    h.runner.cancel();
    await h.flush();
    expect(h.cancels).toEqual(['id3']);
    expect(h.states()).toEqual([
      ['a', 'alt'],
      ['b', 'failed'],
      ['c', 'failed']
    ]);
    expect(h.runner.run?.rows[1].state).toEqual({ kind: 'failed', message: CANCELED_MESSAGE });
    expect(h.requests).toHaveLength(2);
    // Retried: only those, from where the run left off, and the one cancelled mid-way never answers for the new one.
    h.runner.retry();
    await h.flush();
    expect(h.requests.map((r) => r.assetId)).toEqual(['a', 'b', 'b']);
    await h.answer(alt('A blue chair'));
    await h.answer(alt('A green lamp'));
    expect(h.states()).toEqual([
      ['a', 'alt'],
      ['b', 'alt'],
      ['c', 'alt']
    ]);
    expect(h.requests).toHaveLength(4);
  });

  it('stops when no model can describe pictures, listing every image left with why', async () => {
    const h = harness(['a', 'b', 'c']);
    h.runner.start('w1', ['a', 'b', 'c'], CHOICE);
    await h.flush();
    await h.answer({ ok: false, reason: 'unavailable', unavailable: 'ai-off', message: 'AI features are off.' });
    expect(h.states()).toEqual([
      ['a', 'failed'],
      ['b', 'failed'],
      ['c', 'failed']
    ]);
    expect(h.runner.run?.stopped).toBe('AI features are off.');
    expect(h.runner.run?.running).toBe(false);
    expect(h.requests).toHaveLength(1);
  });

  it('leaves an image given a suggestion, removed or given a new file meanwhile as the author has it', async () => {
    const h = harness(['a', 'b', 'c', 'd']);
    h.runner.start('w1', ['a', 'b', 'c', 'd'], CHOICE);
    await h.flush();
    // Described by the author while the run described it: what the run wrote is dropped.
    h.assets.a = { ...h.assets.a, altSuggestion: 'The author’s own words' };
    await h.answer(alt('A red door'));
    // Removed before its turn: never sent.
    delete h.assets.c;
    await h.answer(alt('A blue chair'));
    // Its file replaced after it was described: the text is of the old picture.
    h.assets.d = { ...h.assets.d, hash: 'another-file' };
    await h.answer(alt('A green lamp'));
    expect(h.requests.map((r) => r.assetId)).toEqual(['a', 'b', 'd']);
    expect(h.runner.run?.rows.map((r) => [r.assetId, r.state])).toEqual([
      ['a', { kind: 'left', why: 'described' }],
      ['b', { kind: 'alt', text: 'A blue chair', draft: 'A blue chair', decision: null }],
      ['c', { kind: 'left', why: 'removed' }],
      ['d', { kind: 'left', why: 'changed' }]
    ]);
    // Described after the review shows it, before Apply: nothing is sent for it.
    h.runner.decide('accept');
    expect(h.runner.operations()).toEqual([{ type: 'asset.fillAlt', assetId: 'b', alt: 'A blue chair', hash: 'hash-b' }]);
    h.assets.b = { ...h.assets.b, altSuggestion: 'Mine' };
    expect(h.runner.operations()).toEqual([]);
    // Retry for every image never takes it: only its own Describe again does, as it is now.
    h.runner.retry();
    await h.flush();
    expect(h.requests).toHaveLength(3);
    h.runner.retry(['d']);
    await h.flush();
    expect(h.requests.at(-1)).toMatchObject({ assetId: 'd' });
    await h.answer(alt('A green lamp, new photo'));
    expect(h.runner.run?.rows.find((r) => r.assetId === 'd')).toEqual({
      assetId: 'd',
      hash: 'another-file',
      state: { kind: 'alt', text: 'A green lamp, new photo', draft: 'A green lamp, new photo', decision: null }
    });
  });

  it('never lets an answer to a cancelled request land in the run retried after it', async () => {
    const assets = { a: image('a') };
    const answers: Array<(r: DescribeImageResult) => void> = [];
    let n = 0;
    // A describer whose cancel never answers the request: it answers late, on its own.
    const runner = createAltRunner({
      describe: () => new Promise((resolve) => answers.push(resolve)),
      cancel: () => undefined,
      now: () => ({ opening: 'w1', assets }),
      newId: () => `id${++n}`
    });
    const flush = () => new Promise((r) => setTimeout(r, 0));
    runner.start('w1', ['a'], CHOICE);
    await flush();
    runner.cancel();
    runner.retry();
    await flush();
    expect(answers).toHaveLength(2);
    answers[0](alt('Old answer'));
    await flush();
    expect(runner.run?.rows[0].state).toEqual({ kind: 'working' });
    answers[1](alt('New answer'));
    await flush();
    expect(runner.run?.rows[0].state).toMatchObject({ kind: 'alt', text: 'New answer' });
    expect(runner.run?.running).toBe(false);
  });

  it('applies what is accepted, as edited, in one edit, and drops what is discarded', async () => {
    const h = harness(['a', 'b', 'c', 'd']);
    h.runner.start('w1', ['a', 'b', 'c', 'd'], CHOICE);
    await h.flush();
    await h.answer(alt('A red door'));
    await h.answer(alt('A blue chair'));
    await h.answer({ ok: true, description: { kind: 'decorative' }, by: CHOICE });
    await h.answer({ ok: false, reason: 'failed', message: 'The model failed.' });
    // Nothing is written until the author accepts it.
    expect(h.runner.operations()).toEqual([]);
    h.runner.decide('accept');
    expect(h.runner.operations().map((o) => o.type === 'asset.fillAlt' && o.assetId)).toEqual(['a', 'b']);
    h.runner.decide('discard', 'b');
    h.runner.edit('a', '  A red front door  ');
    const ops = h.runner.operations();
    expect(ops).toEqual([{ type: 'asset.fillAlt', assetId: 'a', alt: 'A red front door', hash: 'hash-a' }]);
    // A text emptied is not applied.
    h.runner.edit('a', '   ');
    expect(h.runner.operations()).toEqual([]);
    h.runner.edit('a', 'A red front door');
    h.runner.applied(ops, [{ filled: 2 }]);
    // Accepted, discarded and decorative leave the review; the one that failed stays, to retry.
    expect(h.states()).toEqual([['d', 'failed']]);
  });

  it('says why the edit left an image as it was', async () => {
    const h = harness(['a', 'b']);
    h.runner.start('w1', ['a', 'b'], CHOICE);
    await h.flush();
    await h.answer(alt('A red door'));
    await h.answer(alt('A blue chair'));
    h.runner.decide('accept');
    const ops = h.runner.operations();
    h.runner.applied(ops, [{ skipped: 'described' }, { filled: 0 }]);
    expect(h.runner.run?.rows.map((r) => [r.assetId, r.state])).toEqual([['a', { kind: 'left', why: 'described' }]]);
  });

  it('ends with its project, and never starts a second run beside one describing', async () => {
    const h = harness(['a', 'b']);
    h.runner.start('w1', ['a', 'b'], CHOICE);
    await h.flush();
    expect(h.runner.start('w1', ['b'], CHOICE)).toBe(false);
    h.runner.follow('w1');
    expect(h.runner.run).not.toBeNull();
    h.setOpening('w2');
    h.runner.follow('w2');
    expect(h.runner.run).toBeNull();
    expect(h.cancels).toEqual(['id2']);
    await h.flush();
    expect(h.requests).toHaveLength(1);
  });

  it('offers the library’s pictures that have no suggested alt text', () => {
    const lib = {
      a: image('a'),
      b: image('b', { altSuggestion: 'Words' }),
      c: image('c', { altSuggestion: '   ' }),
      f: { ...image('f'), kind: 'font' as const }
    };
    expect(undescribedImages(lib).map((a) => a.id)).toEqual(['a', 'c']);
  });
});
