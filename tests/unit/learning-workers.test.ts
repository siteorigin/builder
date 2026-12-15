import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { workerCount, driveQueue, freeSpaceLimit, pauseForSpace } from '../../scripts/learning/workers';
import { batchGuardDir, batchTeacherLimits } from '../../src/main/teacher-batch';

describe('a headless batch with more than one session', () => {
  it('defaults to one and bounds expensive live concurrency', () => {
    expect(workerCount(undefined)).toBe(1);
    expect(workerCount('4')).toBe(4);
    for (const value of ['', '0', '1.5', '5', 'infinity', '-1']) expect(() => workerCount(value)).toThrow(/workers/);
  });

  it('checks the optional free space floor before opening another app or asking a reviewer', () => {
    const gib = 1024 ** 3;
    expect(freeSpaceLimit(undefined)).toBeUndefined();
    expect(freeSpaceLimit('2.5')).toBe(2.5 * gib);
    for (const value of ['', '0', '-2', '1e300', '0.00000000001', 'no']) expect(() => freeSpaceLimit(value)).toThrow(/min-free-gib/);
    expect(
      pauseForSpace(undefined, () => {
        throw new Error('unused');
      })
    ).toBeUndefined();
    expect(pauseForSpace(2.5 * gib, () => 2.5 * gib)).toBeUndefined();
    expect(pauseForSpace(2.5 * gib, () => 2 * gib)).toMatch(/free.*2.5 GiB/i);
    expect(pauseForSpace(2.5 * gib, () => -1)).toMatch(/available space/i);
  });

  it('reserves in plan order, refills only free slots and drains in-flight sessions on pause', async () => {
    const active = new Set<number>();
    const started: number[] = [];
    const ended: number[] = [];
    const releases: Array<() => void> = [];
    let paused = false;
    const run = driveQueue(
      [0, 1, 2, 3, 4],
      2,
      () => paused,
      async (i) => {
        started.push(i);
        active.add(i);
        expect(active.size).toBeLessThanOrEqual(2);
        await new Promise<void>((resolve) => {
          releases[i] = resolve;
        });
        if (i === 2) paused = true;
        active.delete(i);
        ended.push(i);
      }
    );
    expect(started).toEqual([0, 1]);
    releases[1]();
    await new Promise((resolve) => setImmediate(resolve));
    expect(started).toEqual([0, 1, 2]);
    releases[2]();
    await new Promise((resolve) => setImmediate(resolve));
    expect(ended).toEqual([1, 2]);
    releases[0]();
    await run;
    expect(started).toEqual([0, 1, 2]);
    expect(ended).toEqual([1, 2, 0]);
    expect(active.size).toBe(0);
  });

  it('waits for other sessions to close on a failed checkpoint, starting no new session', async () => {
    const closed: number[] = [];
    const started: number[] = [];
    await expect(
      driveQueue(
        [1, 2, 3, 4],
        2,
        () => false,
        async (i) => {
          started.push(i);
          if (i === 2) throw new Error('checkpoint failed');
          await new Promise((resolve) => setImmediate(resolve));
          closed.push(i);
        }
      )
    ).rejects.toThrow(/checkpoint failed/);
    expect(started).toEqual([1, 2]);
    expect(closed).toEqual([1]);
    await driveQueue(
      [5],
      2,
      () => true,
      async (i) => {
        started.push(i);
      }
    );
    expect(started).toEqual([1, 2]);
  });

  it('shares a refusal between sessions immediately and isolates the next command', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'teacher-queue-')));
    const dir = join(root, 'recordings');
    const group = 'b'.repeat(32);
    const other = 'c'.repeat(32);
    try {
      for (const tag of [group, other]) mkdirSync(batchGuardDir(dir, tag), { recursive: true });
      expect(() => batchGuardDir(dir, '../parent')).toThrow();
      const a = batchTeacherLimits(dir, group);
      const b = batchTeacherLimits(dir, group);
      expect(b.stopped).toBeUndefined();
      expect(a.refusal(503, '')).toBeUndefined();
      expect(b.stopped).toBeUndefined();
      const refusal = a.refusal(429, 'a secret from the server')!;
      expect(b.stopped).toEqual(refusal);
      expect(batchTeacherLimits(dir, group).stopped).toEqual(refusal);
      expect(batchTeacherLimits(dir, other).stopped).toBeUndefined();
      expect(readdirSync(batchGuardDir(dir, group))).toEqual(['rate_limit']);
      expect(batchTeacherLimits(dir, 'a'.repeat(32)).stopped?.message).toMatch(/batch/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
