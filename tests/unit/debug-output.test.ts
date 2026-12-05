import { describe, expect, it, vi } from 'vitest';
import { routeDebugOutput } from '../../src/runtime/debug-output';

describe('Vite’s debug output in the preview’s process (#3416)', () => {
  it('sends each debug record whole, however many lines, and writes everything else as before', async () => {
    const written: unknown[] = [];
    const stream = { write: (chunk: unknown) => (written.push(chunk), true) };
    const records: string[] = [];
    const restore = routeDebugOutput(stream, (r) => records.push(r));
    stream.write('2026-12-05T10:00:00.000Z vite:config using resolved config: {\n  root: "/p",\n  base: "/"\n}\n');
    stream.write('Error: a real failure\n    at somewhere\n');
    stream.write(Buffer.from('2026-12-05T10:00:00.002Z vite:deps scanning\n'));
    // A caller waiting to hear its record was written still hears.
    const done = vi.fn();
    (stream.write as (c: unknown, enc: string, cb: () => void) => boolean)('2026-12-05T10:00:00.003Z vite:time 2ms /\n', 'utf8', done);
    await Promise.resolve();
    expect(done).toHaveBeenCalledOnce();
    expect(records).toEqual([
      '2026-12-05T10:00:00.000Z vite:config using resolved config: {\n  root: "/p",\n  base: "/"\n}',
      '2026-12-05T10:00:00.002Z vite:deps scanning',
      '2026-12-05T10:00:00.003Z vite:time 2ms /'
    ]);
    expect(written).toEqual(['Error: a real failure\n    at somewhere\n']);
    restore();
    stream.write('2026-12-05T10:00:01.000Z vite:config after\n');
    expect(records).toHaveLength(3);
    expect(written).toHaveLength(2);
  });
});
