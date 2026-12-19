import { describe, expect, it } from 'vitest';
import { editorBuffers, editorIdleDelay, editorMemory, editorWorkingMemory, recommendEditor } from '../../src/main/editor-models/memory';

const GiB = 1024 ** 3;

describe('editor model memory guidance', () => {
  it.each([
    [32, 10, 'local-4b'],
    [24, 8, 'local-4b'],
    [24, 7.9, 'local-2b'],
    [16, 12, 'local-2b'],
    [16, 6, 'local-2b'],
    [11, 4, 'local-2b'],
    [8, 6, 'local-0.8b'],
    [32, 3, 'local-0.8b'],
    [8, 2, 'local-0.8b'],
    [4, 3, null],
    [64, 1.9, null],
    [16, 0, null]
  ] as const)('uses both %i GiB installed and %f GiB available', (total, available, choice) => {
    const memory = { total: total * GiB, available: available * GiB };
    expect(recommendEditor(memory)).toBe(choice);
    expect(editorIdleDelay(memory)).toBe(available < 2 ? 15_000 : 180_000);
  });
  it('uses smaller buffers under pressure while honouring manual choices', () => {
    const free = { total: 16 * GiB, available: 8 * GiB };
    expect(editorBuffers('auto', free)).toBe('balanced');
    expect(editorBuffers('auto', { ...free, total: 8 * GiB })).toBe('compact');
    expect(editorBuffers('auto', { ...free, available: 3 * GiB })).toBe('compact');
    expect(editorBuffers('fast', { ...free, available: 3 * GiB })).toBe('fast');
    expect(editorBuffers('compact', free)).toBe('compact');
    expect(editorBuffers('auto', free, 3, 3 * GiB)).toBe('balanced');
    expect(editorBuffers('auto', free, 3, 3 * GiB + 1)).toBe('compact');
    expect(editorBuffers('fast', free, 3, 4 * GiB)).toBe('fast');
    expect(editorIdleDelay(free, 'compact')).toBe(60_000);
    expect(editorIdleDelay({ ...free, available: GiB }, 'fast')).toBe(15_000);
  });

  it('estimates helper memory from the actual download, size, platform and buffers', () => {
    for (const platform of ['linux-x64', 'win32-x64', 'darwin-arm64'] as const) {
      for (const size of ['local-0.8b', 'local-2b', 'local-4b'] as const) {
        const [small, normal, fast] = (['compact', 'balanced', 'fast'] as const).map((p) =>
          editorWorkingMemory(platform, size, GiB + 1, p)
        );
        expect(small).toBeGreaterThan(GiB);
        expect(normal).toBeGreaterThan(small);
        expect(fast).toBeGreaterThan(normal);
        expect(normal % (GiB / 4)).toBe(0);
        expect(editorWorkingMemory(platform, size, 2 * GiB + 1, 'balanced')).toBe(normal + GiB);
      }
    }
  });

  it('reports allocatable memory within the system limit', () => {
    const { total, available } = editorMemory();
    expect(total).toBeGreaterThan(0);
    expect(available).toBeGreaterThanOrEqual(0);
    expect(available).toBeLessThanOrEqual(total);
  });
});
