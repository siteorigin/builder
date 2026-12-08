import { describe, expect, it } from 'vitest';
import { TYPE_SCALES, fluidSize, scaleMetrics } from '../../src/shared/type-scale';
import { fluidZoomIssues, fluidZoomIssuesFor } from '../../src/shared/fluid-zoom';
import type { TokenDef } from '../../src/shared/types';

const levels = (v: string, lookup?: (n: string) => string | null) => fluidZoomIssues(v, lookup).map((i) => i.level);

describe('fluid zoom check (WCAG 1.4.4)', () => {
  it('passes compliant and non-fluid sizes', () => {
    expect(levels('16px')).toEqual([]);
    expect(levels('1.5rem')).toEqual([]);
    expect(levels('clamp(1rem, 0.5rem + 2vw, 2rem)')).toEqual([]);
    expect(levels('clamp(1rem, 1rem + 2vw, 2.5rem)')).toEqual([]);
    expect(levels(fluidSize(18, 36))).toEqual([]);
    expect(levels('calc(1rem + 2vw)')).toEqual([]);
  });
  it('errors when the largest size is more than 2.5 times the smallest', () => {
    const [i] = fluidZoomIssues('clamp(1rem, 1rem + 4vw, 3rem)');
    expect(i).toMatchObject({ level: 'error', suggestion: '2.5rem' });
    expect(levels(fluidSize(16, 41))).toEqual(['error']);
  });
  it('warns when the preferred size has no positive rem part', () => {
    expect(fluidZoomIssues('clamp(1rem, 3vw, 2rem)')[0]).toMatchObject({ level: 'warning', suggestion: '1rem + 3vw' });
    expect(levels('clamp(1rem, 3vw - 0.5rem, 2rem)')).toEqual(['warning']);
    expect(levels('clamp(1rem, 20px + 1vw, 2rem)')).toEqual(['warning']);
  });
  it('reads small, large and dynamic viewport units and rounds a suggestion down', () => {
    expect(levels('clamp(1rem, 6dvw, 4rem)')).toEqual(['error', 'warning']);
    expect(fluidZoomIssues('clamp(1.25rem, 1.25rem + 1vw, 4rem)')[0].suggestion).toBe('3.125rem');
  });
  it('resolves a fallback holding a function', () => {
    expect(levels('clamp(1rem, 1rem + 5vw, var(--so-x, calc(4rem)))')).toEqual(['error']);
  });
  it('resolves deeper fallbacks, rounds suggestions safely and skips mixed viewport units', () => {
    expect(levels('clamp(1rem, 1rem + 5vw, var(--x, calc(var(--y, 4rem))))')).toEqual(['error']);
    expect(levels('clamp(1.38rem, 1rem + 1vw, 3.45rem)')).toEqual([]);
    expect(levels('clamp(1rem, 1rem + 5vw, calc(4rem + 100lvw - 100svw))')).toEqual([]);
  });
  it('reports both', () => {
    expect(levels('clamp(1rem, 5vw, 4rem)')).toEqual(['error', 'warning']);
  });
  it('resolves chained token references first', () => {
    const tokens: TokenDef[] = [
      { id: 'size.lo', label: 'Lo', group: 'space', value: { token: 'size.lo2' } },
      { id: 'size.lo2', label: 'Lo2', group: 'space', value: '1rem' },
      { id: 'size.hi', label: 'Hi', group: 'space', value: '4rem' }
    ] as TokenDef[];
    expect(fluidZoomIssuesFor(tokens, 'clamp(var(--so-size-lo), 1rem + 2vw, var(--so-size-hi))').map((i) => i.level)).toEqual(['error']);
    expect(fluidZoomIssuesFor(tokens, 'clamp(var(--so-size-lo), 1rem + 2vw, var(--so-missing))')).toEqual([]);
    expect(fluidZoomIssuesFor(tokens, 'clamp(var(--so-size-lo), 1rem + 2vw, var(--so-missing, 2rem))')).toEqual([]);
  });
  it('finds nothing wrong with the bundled type scales', () => {
    for (const scale of TYPE_SCALES)
      for (const [role, m] of Object.entries(scaleMetrics(scale.id)))
        expect([scale.id, role, fluidZoomIssues(m.size)]).toEqual([scale.id, role, []]);
  });
});
