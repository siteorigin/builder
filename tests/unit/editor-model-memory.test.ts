import { describe, expect, it } from 'vitest';
import { editorIdleDelay, editorMemory, recommendEditor } from '../../src/main/editor-models/memory';

const GiB = 1024 ** 3;

describe('editor model memory guidance', () => {
  it.each([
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
  it('reports allocatable memory within the system limit', () => {
    const { total, available } = editorMemory();
    expect(total).toBeGreaterThan(0);
    expect(available).toBeGreaterThanOrEqual(0);
    expect(available).toBeLessThanOrEqual(total);
  });
});
