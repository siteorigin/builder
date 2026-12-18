/**
 * Project health's responsive layout check (#5307): one page of the project open, measured at phone, tablet and
 * desktop widths by the layout inspection, only when asked. One check runs for a project at a time, and it is called
 * off by a second, by its asker, and by the project closing; what it found is listed once per element, at every width
 * it appeared at. The inspection is a stand-in here (layout-inspection.test.ts has the real one).
 */
import { describe, expect, it } from 'vitest';
import { NOT_OPEN, NO_PAGE, STOPPED, createResponsiveChecks, type ResponsiveCheckDeps } from '../../src/main/responsive-check';
import {
  findingPreset,
  needsLook,
  responsiveRows,
  responsiveWidthResult,
  unlistedContrast,
  type ResponsiveWidthResult
} from '@shared/responsive-check';

const ref = { owner: { kind: 'page' as const, id: 'p_home' }, nodeId: 'n_hero' };

/** Checks against a project open as `w1` with a page `p_home`, each width answered by `answer` once asked. */
function setup(answer: (width: number, signal: AbortSignal) => Promise<unknown> = async () => ({ issues: [] })) {
  let opening: string | null = 'w1';
  const asked: number[] = [];
  const signals: AbortSignal[] = [];
  const deps: ResponsiveCheckDeps = {
    opening: () => opening,
    hasPage: (id) => id === 'p_home',
    inspect: (_pageId, width, _live, signal) => {
      asked.push(width);
      signals.push(signal);
      return answer(width, signal);
    }
  };
  return { checks: createResponsiveChecks(deps), asked, signals, close: () => (opening = null), deps };
}

/** A measurement that waits until it is called off, then answers as the inspection then does. */
const held = (_w: number, signal: AbortSignal) =>
  new Promise<unknown>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('The check was stopped.'))));

describe('the responsive layout check (#5307)', () => {
  it('measures the page at phone, tablet and desktop widths, and lists what each found', async () => {
    const { checks, asked } = setup(async (width) => ({
      issues: [
        { kind: 'element-overflow', message: 'Extends beyond the viewport.', text: 'Book now', ref },
        // Already listed by Project health from the project itself: not the check's.
        { kind: 'missing-alt', message: 'No alt.' },
        ...(width === 390 ? [{ kind: 'small-tap-target', message: 'This link is 20×20px.', ref, count: 3 }] : [])
      ],
      checks: { contrast: { checked: 1, failed: 0, unverified: 0 } },
      previewRevision: 4
    }));
    const r = await checks.check('w1', 'p_home');
    expect(asked).toEqual([390, 834, 1280]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.widths.map((w) => [w.viewport, w.width, w.findings.map((f) => f.kind), w.previewRevision])).toEqual([
      ['phone', 390, ['element-overflow', 'small-tap-target'], 4],
      ['tablet', 834, ['element-overflow'], 4],
      ['desktop', 1280, ['element-overflow'], 4]
    ]);
    // Once per element, at every width it was found at.
    expect(responsiveRows(r.widths).map((row) => [row.kind, row.viewports, row.count, row.ref])).toEqual([
      ['element-overflow', ['phone', 'tablet', 'desktop'], undefined, ref],
      ['small-tap-target', ['phone'], 3, ref]
    ]);
  });

  it('says a width it could not measure, and keeps the others', async () => {
    const { checks } = setup(async (width) => {
      if (width === 834) throw new Error('The preview did not respond in time.');
      return width === 1280 ? { error: 'The preview is not running.' } : { issues: [] };
    });
    const r = await checks.check('w1', 'p_home');
    expect(r.ok && r.widths.map((w) => w.error)).toEqual([
      undefined,
      'The preview did not respond in time.',
      'The preview is not running.'
    ]);
  });

  it('measures nothing for a project no longer open, or a page the site doesn’t have', async () => {
    const { checks, asked } = setup();
    expect(await checks.check('w2', 'p_home')).toEqual({ ok: false, message: NOT_OPEN });
    expect(await checks.check('w1', 'p_gone')).toEqual({ ok: false, message: NO_PAGE });
    expect(await checks.check(7, 'p_home')).toEqual({ ok: false, message: NOT_OPEN });
    expect(await checks.check('w1', 7)).toEqual({ ok: false, message: NOT_OPEN });
    expect(asked).toEqual([]);
  });

  it('is called off by its asker, by a second check, and by the project closing, its windows with it', async () => {
    const one = setup(held);
    const first = one.checks.check('w1', 'p_home');
    await Promise.resolve();
    expect(one.signals.map((s) => s.aborted)).toEqual([false, false, false]);
    one.checks.cancel('w1');
    expect(await first).toEqual({ ok: false, message: STOPPED, stopped: true });
    expect(one.signals.every((s) => s.aborted)).toBe(true);

    // A second check for the project calls the first off; its own answer stands.
    const releases: Array<() => void> = [];
    const two = setup((w, signal) =>
      two.signals.length > 3 ? new Promise((r) => releases.push(() => r({ issues: [] }))) : held(w, signal)
    );
    const before = two.checks.check('w1', 'p_home');
    await Promise.resolve();
    const after = two.checks.check('w1', 'p_home');
    expect(await before).toEqual({ ok: false, message: STOPPED, stopped: true });
    expect(two.signals.slice(0, 3).every((s) => s.aborted)).toBe(true);
    expect(two.signals.slice(3).some((s) => s.aborted)).toBe(false);
    expect(releases).toHaveLength(3);
    for (const r of releases) r();
    expect((await after).ok).toBe(true);

    // The project closing calls every check off.
    const three = setup(held);
    const closing = three.checks.check('w1', 'p_home');
    await Promise.resolve();
    three.close();
    three.checks.cancelAll();
    expect(await closing).toEqual({ ok: false, message: STOPPED, stopped: true });
    expect(three.signals.every((s) => s.aborted)).toBe(true);
  });

  it('gives no answer for a project closed while it measured', async () => {
    let close = (): void => undefined;
    const { checks, close: closed } = setup(async () => (close(), { issues: [] }));
    close = closed;
    expect(await checks.check('w1', 'p_home')).toEqual({ ok: false, message: NOT_OPEN, stopped: true });
  });
});

describe('a width’s report as the check lists it', () => {
  it('keeps the kinds an author acts on, and what names the element', () => {
    const w = responsiveWidthResult('phone', {
      issues: [
        { kind: 'horizontal-overflow', message: 'The page is 420px wide in a 390px viewport.' },
        { kind: 'clipped-text', message: 'Cut off.', text: '  ', ref },
        { kind: 'low-contrast', message: 'Text contrast is 2:1.', text: 'Hours' },
        { kind: 'broken-image', message: 'Image /a.jpg failed to load.' },
        { kind: 'heading-structure', message: 'The page has 2 h1 headings.' },
        null
      ]
    });
    expect(w.findings).toEqual([
      { kind: 'horizontal-overflow', message: 'The page is 420px wide in a 390px viewport.' },
      { kind: 'clipped-text', message: 'Cut off.', ref },
      { kind: 'low-contrast', message: 'Text contrast is 2:1.', text: 'Hours' },
      { kind: 'broken-image', message: 'Image /a.jpg failed to load.' }
    ]);
    expect(responsiveWidthResult('tablet', null).error).toBe('The page could not be measured.');
  });

  it('lists the page scrolling sideways once, with what each width measured', () => {
    const at = (viewport: 'phone' | 'tablet', px: number): ResponsiveWidthResult =>
      responsiveWidthResult(viewport, { issues: [{ kind: 'horizontal-overflow', message: `The page is ${px}px wide.` }] });
    const rows = responsiveRows([at('phone', 420), at('tablet', 900)]);
    expect(rows.map((r) => [r.viewports, r.measures])).toEqual([
      [
        ['phone', 'tablet'],
        [
          { viewport: 'phone', message: 'The page is 420px wide.' },
          { viewport: 'tablet', message: 'The page is 900px wide.' }
        ]
      ]
    ]);
  });

  it('keeps apart two elements of one kind, two pictures of one element, and two overlaps of one box', () => {
    const other = { owner: ref.owner, nodeId: 'n_card' };
    const w = responsiveWidthResult('phone', {
      checks: { tapTargets: { checked: 4, failed: 2, unverified: 0 } },
      issues: [
        { kind: 'small-tap-target', message: 'This link is 20×20px.', ref, count: 3 },
        { kind: 'small-tap-target', message: 'This link is 20×20px.', ref: other },
        { kind: 'broken-image', message: 'Image /a.jpg failed to load.', ref },
        { kind: 'broken-image', message: 'Image /b.jpg failed to load.', ref },
        { kind: 'overlap', message: 'Overlaps by 4×4px.', ref, with: { ref: other } },
        { kind: 'overlap', message: 'Overlaps by 4×4px.', ref, with: { ref: { owner: ref.owner, nodeId: 'n_logo' } } }
      ]
    });
    expect(w.checks?.tapTargets.failed).toBe(2);
    expect(w.findings[0].count).toBe(3);
    expect(w.findings[4].withRef).toEqual(other);
    expect(responsiveRows([w])).toHaveLength(6);
  });

  it('keeps text whose contrast couldn’t be measured, apart from a confirmed fault', () => {
    const at = (viewport: 'phone' | 'desktop') =>
      responsiveWidthResult(viewport, {
        checks: { contrast: { checked: 2, failed: 0, unverified: 1 } },
        issues: [{ kind: 'contrast-unverified', message: 'Over an image.', text: 'Now only the exceptions wait', ref }]
      });
    const rows = responsiveRows([at('phone'), at('desktop')]);
    expect(rows.map((r) => [r.kind, needsLook(r.kind), r.viewports, r.text])).toEqual([
      ['contrast-unverified', true, ['phone', 'desktop'], 'Now only the exceptions wait']
    ]);
    expect(needsLook('low-contrast')).toBe(false);
    // Other words under one reference are other text, each at the width it showed.
    const words = (viewport: 'phone' | 'tablet', text: string) =>
      responsiveWidthResult(viewport, { issues: [{ kind: 'contrast-unverified', message: 'Over an image.', text, ref }] });
    expect(responsiveRows([words('phone', 'Book now'), words('tablet', 'Reserve a table')]).map((r) => [r.text, r.viewports])).toEqual([
      ['Book now', ['phone']],
      ['Reserve a table', ['tablet']]
    ]);
  });

  it('counts the most places any width found, two findings of the same words at one width among them', () => {
    const at = (viewport: 'phone' | 'desktop', findings: number) =>
      responsiveWidthResult(viewport, {
        issues: Array.from({ length: findings }, () => ({ kind: 'contrast-unverified', message: 'Over an image.', text: 'Book', ref }))
      });
    const [row] = responsiveRows([at('phone', 1), at('desktop', 2)]);
    expect([row.count, row.measures.map((m) => m.count)]).toEqual([2, [undefined, 2]]);
  });

  it('counts the unmeasured text beyond what the findings stand for', () => {
    const w = (unverified: number) =>
      responsiveWidthResult('phone', {
        checks: { contrast: { checked: 9, failed: 0, unverified } },
        issues: [
          { kind: 'contrast-unverified', message: 'Over an image.', count: 3 },
          { kind: 'contrast-unverified', message: 'Over a gradient.' },
          { kind: 'low-contrast', message: 'Text contrast is 2:1.' }
        ]
      });
    expect([unlistedContrast(w(4)), unlistedContrast(w(7)), unlistedContrast(responsiveWidthResult('phone', {}))]).toEqual([0, 3, 0]);
  });
});

describe('the size a finding is shown at (#6975)', () => {
  it('styles Phone or Tablet alone for an editable element found at that size alone, and nothing else', () => {
    expect(findingPreset({ viewports: ['phone'] }, true)).toBe('phone');
    expect(findingPreset({ viewports: ['tablet'] }, true)).toBe('tablet');
    // Desktop is where a page is designed: shown, as before, at its width.
    expect(findingPreset({ viewports: ['desktop'] }, true)).toBeNull();
    expect(findingPreset({ viewports: ['phone', 'tablet'] }, true)).toBeNull();
    expect(findingPreset({ viewports: ['phone'] }, false)).toBeNull();
  });
});
