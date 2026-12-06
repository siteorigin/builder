import { describe, expect, it, vi } from 'vitest';
import { routeDebugOutput } from '../../src/runtime/debug-output';

describe('Vite’s debug output in the preview’s process (#3416)', () => {
  it('sends each debug record whole, however many lines, and writes everything else as before', async () => {
    const written: unknown[] = [];
    const calls: unknown[][] = [];
    const stream = { write: (chunk: unknown, ...rest: unknown[]) => (written.push(chunk), calls.push([chunk, ...rest]), true) };
    const records: string[] = [];
    const restore = routeDebugOutput(stream, (r) => records.push(r));
    stream.write('2026-12-05T10:00:00.000Z vite:config using resolved config: {\n  root: "/p",\n  base: "/"\n}\n');
    stream.write('Error: a real failure\n    at somewhere\n');
    // A project's own timestamped line is no debug record, nor is text written in another encoding.
    stream.write('2026-12-05T10:00:00.001Z ERROR database connection failed\n');
    (stream.write as (c: unknown, enc: string) => boolean)('2026-12-05T10:00:00.001Z vite:x hex', 'hex');
    stream.write(Buffer.from('2026-12-05T10:00:00.002Z vite:deps scanning\n'));
    // A caller waiting to hear its record was written still hears.
    const done = vi.fn();
    (stream.write as (c: unknown, enc: string, cb: () => void) => boolean)('2026-12-05T10:00:00.003Z vite:time 2ms /\n', 'utf8', done);
    (stream.write as (c: unknown, cb: () => void) => boolean)('2026-12-05T10:00:00.004Z vite:time 1ms /a\n', done);
    await Promise.resolve();
    expect(done).toHaveBeenCalledTimes(2);
    expect(records).toEqual([
      '2026-12-05T10:00:00.000Z vite:config using resolved config: {\n  root: "/p",\n  base: "/"\n}',
      '2026-12-05T10:00:00.002Z vite:deps scanning',
      '2026-12-05T10:00:00.003Z vite:time 2ms /',
      '2026-12-05T10:00:00.004Z vite:time 1ms /a'
    ]);
    expect(written).toEqual([
      'Error: a real failure\n    at somewhere\n',
      '2026-12-05T10:00:00.001Z ERROR database connection failed\n',
      '2026-12-05T10:00:00.001Z vite:x hex'
    ]);
    // What it passes on reaches stderr as written: its encoding too.
    expect(calls[2]).toEqual(['2026-12-05T10:00:00.001Z vite:x hex', 'hex']);
    restore();
    stream.write('2026-12-05T10:00:01.000Z vite:config after\n');
    expect(records).toHaveLength(4);
    expect(written).toHaveLength(4);
  });

  it('drops a record it cannot send, and still tells the writer it was written', async () => {
    const stream = { write: (_chunk: unknown) => true };
    routeDebugOutput(stream, () => {
      throw new Error('the channel is closed');
    });
    const done = vi.fn();
    expect((stream.write as (c: unknown, cb: () => void) => boolean)('2026-12-05T10:00:00.000Z vite:deps x\n', done)).toBe(true);
    await Promise.resolve();
    expect(done).toHaveBeenCalledOnce();
  });
});
