import { describe, expect, it } from 'vitest';
import {
  RADIUS_CORNERS,
  STYLE_PROP_MAP,
  cascadeStyles,
  cornerRules,
  flattenContainers,
  flattenStates,
  flattenStyles,
  partStyleControls,
  placementStyleControls,
  styleSetFor,
  styleToCss,
  validateStyleValue
} from '@shared/styles';
import { cornerOverruled, styleUnder } from '../../src/renderer/src/lib/style-source';

describe('per-corner radius', () => {
  it('writes each corner as its logical CSS longhand, from a length or a radius style', () => {
    expect(RADIUS_CORNERS.flatMap((c) => styleToCss(c, '4px'))).toEqual([
      'border-start-start-radius: 4px',
      'border-start-end-radius: 4px',
      'border-end-start-radius: 4px',
      'border-end-end-radius: 4px'
    ]);
    for (const c of RADIUS_CORNERS) {
      expect(STYLE_PROP_MAP[c]).toMatchObject({ kind: 'length', tokenGroup: 'radius', advanced: true });
      expect(validateStyleValue(c, '50%')).toBeNull();
      expect(validateStyleValue(c, { token: 'radius.md' })).toBeNull();
      expect(validateStyleValue(c, '-4px')).not.toBeNull();
      expect(validateStyleValue(c, { token: 'color.text' })).not.toBeNull();
    }
  });

  it('is offered wherever Corner radius is', () => {
    for (const kind of ['element', 'text', 'image', 'link', 'icon'])
      expect(styleSetFor({ kind })).toEqual(expect.arrayContaining(RADIUS_CORNERS));
    const def = { kind: 'managed' as const, parts: { card: { nodeId: 'card', label: 'Card', styleControls: ['radius', 'shadow'] } } };
    expect(partStyleControls(def as never, 'card')).toEqual(['radius', ...RADIUS_CORNERS, 'shadow']);
    expect(placementStyleControls(def as never, 'card', false)).toEqual(['radius', ...RADIUS_CORNERS, 'shadow']);
    const code = { kind: 'code' as const, parts: {} };
    expect(placementStyleControls(code as never, 'root', true)).toEqual(expect.arrayContaining(RADIUS_CORNERS));
  });

  it('shows through the shorthand that wins the corner', () => {
    // A Corner radius for phones beats a corner set for All sizes there.
    const styles = { base: { radiusStartStart: '20px' }, phone: { radius: '4px' } };
    const read = cornerRules(styles);
    expect(styleUnder({ prop: 'radiusStartStart', scope: 'tablet', styles: read, inherited: undefined }).value).toBe('20px');
    expect(read?.phone?.radiusStartStart).toBe('4px');
    expect(
      styleUnder({ prop: 'radiusEndEnd', scope: 'phone', styles: cornerRules({ base: { radius: '8px' } }), inherited: undefined })
    ).toEqual({ value: '8px', from: 'all-sizes' });
  });

  it('leaves out a corner that a stronger Corner radius beats', () => {
    const won = cascadeStyles([
      { styles: { base: { radiusStartStart: '2px' } }, strength: 1 },
      { styles: { base: { radius: '18px', radiusEndEnd: '6px' } }, strength: 2 }
    ]);
    expect(won.phone).toEqual({ radius: '18px', radiusEndEnd: '6px' });
    // One every size overrides is not what the design gives All sizes either.
    const sized = cascadeStyles([
      {
        styles: { base: { radiusStartStart: '20px' }, phone: { radius: '4px' }, tablet: { radius: '4px' }, desktop: { radius: '4px' } },
        strength: 1
      }
    ]);
    expect(sized.base?.radiusStartStart).toBeUndefined();
    // One that still wins at some size is.
    const some = cascadeStyles([{ styles: { base: { radiusStartStart: '20px' }, phone: { radius: '4px' } }, strength: 1 }]);
    expect(some.base?.radiusStartStart).toBe('20px');
  });

  it('keeps the cascade when layers are folded into one element', () => {
    const flat = flattenStyles([
      { styles: { base: { radiusStartStart: '2px' } }, strength: 1 },
      { styles: { base: { radius: '18px', radiusEndEnd: '6px' } }, strength: 2 }
    ]);
    expect(flat.base).toEqual({ radius: '18px', radiusEndEnd: '6px' });
    // A corner over weaker Extra CSS replays after its shorthand, which keeps the other corners.
    const custom = flattenStyles([
      { styles: { base: { customCss: 'border-radius: 12px' } }, strength: 1 },
      { styles: { base: { radiusStartStart: '2px' } }, strength: 2 }
    ]);
    expect(custom.base?.customCss).toContain('border-radius: 12px');
    expect(String(custom.base?.customCss).indexOf('border-start-start-radius: 2px')).toBeGreaterThan(
      String(custom.base?.customCss).indexOf('border-radius: 12px')
    );
  });

  it('defers a look’s corner to a stronger placement only where its rule applies', () => {
    const overruled = (placement: object, scope: 'base' | 'phone' | 'cq-narrow', state: 'hover' | 'selected' | null = null) =>
      cornerOverruled({
        layers: [
          { styles: { base: { radius: '12px' } }, strength: 1 },
          { styles: placement, strength: 2 }
        ],
        ownLayer: 0,
        prop: 'radiusStartStart',
        scope,
        state,
        preview: 'desktop'
      });
    expect(overruled({ base: { radiusStartStart: '2px' } }, 'phone')).toBe(true);
    expect(overruled({ desktop: { radiusStartStart: '2px' } }, 'base')).toBe(false);
    expect(overruled({ 'cq-narrow': { radiusStartStart: '2px' } }, 'cq-narrow')).toBe(true);
    expect(overruled({ base: { radiusStartStart: '2px' } }, 'base', 'hover')).toBe(true);
    expect(overruled({ base: { radiusEndEnd: '2px' } }, 'base')).toBe(false);
    expect(overruled({ base: { radiusStartStart: '2px' } }, 'base', 'selected')).toBe(false);
    expect(overruled({ 'base:selected': { radiusStartStart: '2px' } }, 'base', 'selected')).toBe(true);
  });

  it('drops a hover corner a stronger hover radius beats', () => {
    const states = flattenStates([
      { styles: { 'phone:hover': { radiusStartStart: '2px' } }, strength: 1 },
      { styles: { 'base:hover': { radius: '18px' } }, strength: 2 }
    ]);
    expect(states).toEqual({ 'base:hover': { radius: '18px' } });
  });

  it('folds different corners from different layers in a container width', () => {
    const out = flattenContainers([
      { styles: { 'cq-narrow': { radiusStartStart: '2px' } }, strength: 1 },
      { styles: { base: { radiusEndEnd: '6px' } }, strength: 2 }
    ]);
    expect(out?.['cq-narrow']).toEqual({ radiusStartStart: '2px' });
  });

  it('folds a container Corner radius over the weaker corner it covers', () => {
    const out = flattenContainers([
      { styles: { 'cq-narrow': { radiusStartStart: '2px' } }, strength: 1 },
      { styles: { 'cq-narrow': { radius: '18px' } }, strength: 2 }
    ]);
    expect(out).toEqual({ 'cq-narrow': { radius: '18px' } });
    // A stronger corner over a weaker radius keeps both.
    const kept = flattenContainers([
      { styles: { 'cq-narrow': { radius: '18px' } }, strength: 1 },
      { styles: { 'cq-narrow': { radiusStartStart: '2px' } }, strength: 2 }
    ]);
    expect(kept).toEqual({ 'cq-narrow': { radius: '18px', radiusStartStart: '2px' } });
  });
});
