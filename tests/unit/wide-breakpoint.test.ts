// Wide (1440px and over) as a screen size of its own (#5384), where Desktop's rules reach it: the visibility fold, the
// packing of folded styles, Layers' "this size only" commands, the generator's band-limited hide, the operation schema
// and style paste all follow the overlap.
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { generateSiteCss } from '@generator/index';
import { applyOperations } from '@pipeline/apply';
import { validateOperation, type EditOperation } from '@shared/ops';
import { pageNodeClass } from '@shared/component-names';
import { hideHereEdits, ownVisibility, showHereEdits } from '@shared/layers';
import { cascadeStyles, displayWinner, flattenStyles, hideKeptToBand, resolveVisibility } from '@shared/styles';
import type { ElementNode, ElementRef, ProjectState, ResponsiveStyles } from '@shared/types';
import { hiddenEverywhere } from '@generator/search';
import { visibleReach } from '@agent/preview-check';
import { captureStyle, planStylePaste } from '../../src/renderer/src/lib/style-copy';
import { styleUnder } from '../../src/renderer/src/lib/style-source';

function site(styles: Record<string, ResponsiveStyles>): ProjectState {
  const s = createStarterState('business', 'Wide', false);
  const home = s.pages[s.site.homePageId];
  for (const [id, st] of Object.entries(styles)) {
    home.nodes[id] = { id, kind: 'element', tag: 'div', children: [], styles: st } as ElementNode;
    home.rootIds.push(id);
  }
  return s;
}
const owner = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });
const ref = (s: ProjectState, nodeId: string): ElementRef => ({ owner: owner(s), instancePath: [], nodeId });
const node = (s: ProjectState, id: string) => s.pages[s.site.homePageId].nodes[id];
function apply(s: ProjectState, ops: unknown[]): ProjectState {
  const parsed = ops.map((o) => {
    const v = validateOperation(o);
    if (!v.ok) throw new Error(v.message);
    return v.op;
  });
  return applyOperations(s, parsed as EditOperation[]).state;
}

describe('Wide in the visibility fold', () => {
  it('keeps a Desktop hide to its band where Wide shows the element again', () => {
    const folded = resolveVisibility({ desktop: { hidden: true }, wide: { hidden: false } });
    expect(folded).toEqual({ desktop: { hidden: true }, wide: { hidden: false } });
    expect(hideKeptToBand(folded, 'desktop')).toBe(true);
    expect(displayWinner([{ desktop: { hidden: true }, wide: { hidden: false } }], 'desktop')).toBe('none');
    expect(displayWinner([{ desktop: { hidden: true }, wide: { hidden: false } }], 'wide')).toBe('shown');
  });

  it('lets a Desktop show reach Wide over a hide at every size', () => {
    const folded = resolveVisibility({ base: { hidden: true }, desktop: { hidden: false } });
    expect(folded).toEqual({ base: {}, phone: { hidden: true }, tablet: { hidden: true }, desktop: {} });
    expect(displayWinner([{ base: { hidden: true }, desktop: { hidden: false } }], 'wide')).toBe('shown');
  });

  it('leaves a Desktop hide reaching Wide as one rule, and the three narrower sizes as they always folded', () => {
    expect(resolveVisibility({ desktop: { hidden: true } })).toEqual({ desktop: { hidden: true } });
    expect(hideKeptToBand({ desktop: { hidden: true } }, 'desktop')).toBe(false);
    expect(resolveVisibility({ base: { hidden: true }, phone: { hidden: false } })).toEqual({
      base: {},
      phone: {},
      tablet: { hidden: true },
      desktop: { hidden: true }
    });
  });

  it('keeps Wide’s own hide beside a layout of its own where Desktop’s hide reaches it too', () => {
    const styles: ResponsiveStyles = { phone: { hidden: false }, desktop: { hidden: true }, wide: { layout: 'grid', hidden: true } };
    expect(resolveVisibility(styles).wide).toEqual({ layout: 'grid', hidden: true });
    expect(displayWinner([styles], 'wide')).toBe('hidden');
  });

  it('writes the Desktop hide for 1024px to 1439px only when Wide shows it', () => {
    const css = generateSiteCss(site({ n_x: { desktop: { hidden: true }, wide: { hidden: false } } }));
    const cls = pageNodeClass('n_x');
    expect(css).toMatch(
      new RegExp(`@media \\(min-width: 1024px\\) and \\(max-width: 1439\\.98px\\) \\{\\s*\\.${cls} \\{\\s*display: none;`)
    );
    const reaching = generateSiteCss(site({ n_x: { desktop: { hidden: true } } }));
    expect(reaching).not.toContain('(max-width: 1439.98px)');
  });
});

describe('Wide in folded styles', () => {
  it('writes Wide’s value again where it matches All sizes but Desktop’s would reach it', () => {
    const out = flattenStyles([{ styles: { base: { opacity: 0.4 }, desktop: { opacity: 1 }, wide: { opacity: 0.4 } }, strength: 1 }]);
    const at = cascadeStyles([{ styles: out, strength: 1 }]);
    expect([at.phone?.opacity, at.tablet?.opacity, at.desktop?.opacity, at.wide?.opacity]).toEqual([0.4, 0.4, 1, 0.4]);
  });
});

describe('Wide in the cascade a detach writes', () => {
  it('keeps a placement’s Desktop show over a design hiding Wide alone, as the stylesheet shows it', () => {
    const design: ResponsiveStyles = { wide: { hidden: true } };
    const at = cascadeStyles([
      { styles: design, strength: 1 },
      { styles: { desktop: { hidden: false } }, strength: 3, wideColumns: true, unhides: [design] }
    ]);
    expect(at.wide?.hidden).not.toBe(true);
    expect(at.desktop?.hidden).not.toBe(true);
  });

  it('ranks that show in Desktop’s block, where a later Wide hide of the same strength still wins', () => {
    const earlier: ResponsiveStyles = { wide: { hidden: true } };
    const at = cascadeStyles([
      { styles: earlier, strength: 2 },
      { styles: { desktop: { hidden: false } }, strength: 2, unhides: [earlier] }
    ]);
    expect(at.wide?.hidden).toBe(true);
  });
});

describe('Wide in Layers’ visibility commands', () => {
  it('hides on Desktop only by showing Wide again, and reads each size', () => {
    const s = site({ n_x: {} });
    const edits = hideHereEdits(s, node(s, 'n_x'), 'desktop');
    expect(edits).toEqual([
      { scope: 'desktop', value: true },
      { scope: 'wide', value: false }
    ]);
    const after = apply(
      s,
      edits.map((e) => ({ type: 'node.setStyle', owner: owner(s), nodeId: 'n_x', scope: e.scope, property: 'hidden', value: e.value }))
    );
    expect(ownVisibility(after, node(after, 'n_x')).hiddenAt).toEqual(['desktop']);
  });

  it('reads a Desktop hide on Wide screens, and shows Wide alone with a setting of its own', () => {
    const s = site({ n_x: { desktop: { hidden: true } } });
    expect(ownVisibility(s, node(s, 'n_x')).hiddenAt).toEqual(['desktop', 'wide']);
    expect(showHereEdits(s, node(s, 'n_x'), 'wide')).toEqual([{ scope: 'wide', value: false }]);
  });
});

describe('Wide in operations and style paste', () => {
  it('accepts Wide at rest and in a state, and still refuses the tablet-and-up block', () => {
    const base = { type: 'node.setStyle', owner: { kind: 'page', id: 'p' }, nodeId: 'n', property: 'opacity', value: 0.5 };
    expect(validateOperation({ ...base, scope: 'wide' }).ok).toBe(true);
    expect(validateOperation({ ...base, scope: 'wide', state: 'hover' }).ok).toBe(true);
    expect(validateOperation({ ...base, scope: 'tabletAndUp' }).ok).toBe(false);
  });

  it('pastes Desktop without touching a Wide value of its own, and matching the copy clears it', () => {
    const s = site({ n_from: { desktop: { opacity: 0.8 } }, n_to: { wide: { opacity: 0.3 } } });
    const copy = captureStyle(s, ref(s, 'n_from'))!;
    const desktop = planStylePaste(s, copy, ref(s, 'n_to'), 'desktop');
    const pasted = applyOperations(s, desktop.operations).state;
    expect(node(pasted, 'n_to')).toMatchObject({ styles: { desktop: { opacity: 0.8 }, wide: { opacity: 0.3 } } });
    // Wide takes nothing of a copy that sets nothing for it.
    expect(planStylePaste(s, copy, ref(s, 'n_to'), 'wide').operations).toEqual([]);
    const every = applyOperations(s, planStylePaste(s, copy, ref(s, 'n_to'), 'every').operations).state;
    const styles = (node(every, 'n_to') as ElementNode).styles;
    expect(styles?.desktop?.opacity).toBe(0.8);
    expect(styles?.wide?.opacity).toBeUndefined();
    expect(cascadeStyles([{ styles, strength: 1 }]).wide?.opacity).toBe(0.8);
  });
});

describe('Wide where other features read sizes', () => {
  it('names no Desktop value under Wide when Wide sets a property writing the same CSS', () => {
    const inherited: ResponsiveStyles = { base: { layout: 'grid' }, desktop: { gridTemplate: '1fr 2fr' }, wide: { columns: 4 } };
    expect(styleUnder({ prop: 'gridTemplate', scope: 'wide', styles: {}, inherited, designSizesWin: true })).toEqual({
      value: undefined,
      from: undefined
    });
    // Without its own, Wide shows Desktop's, and says so.
    expect(
      styleUnder({
        prop: 'gridTemplate',
        scope: 'wide',
        styles: {},
        inherited: { desktop: { gridTemplate: '1fr 2fr' } },
        designSizesWin: true
      })
    ).toEqual({ value: '1fr 2fr', from: 'size', fromScope: 'desktop' });
  });

  it('keeps text hidden at every size out of search when Wide only colours it', () => {
    const hidden = { phone: { hidden: true }, tablet: { hidden: true }, desktop: { hidden: true } };
    expect(hiddenEverywhere({ ...hidden, wide: { customCss: 'color: red' } })).toBe(true);
    expect(hiddenEverywhere({ ...hidden, wide: { customCss: 'transition-property: display' } })).toBe(true);
    expect(hiddenEverywhere({ ...hidden, wide: { customCss: 'display: grid' } })).toBe(false);
    expect(hiddenEverywhere({ ...hidden, wide: { hidden: false } })).toBe(false);
  });

  it('has the AI measure Wide desktop after a change to Wide alone', () => {
    const s = site({ n_x: {} });
    const op = (scope: string) =>
      ({ type: 'node.setStyle', owner: owner(s), nodeId: 'n_x', scope, property: 'opacity', value: 0.5 }) as EditOperation;
    expect(visibleReach([op('wide')], s).wide).toBe(true);
    expect(visibleReach([op('desktop')], s).wide).toBe(false);
    expect(visibleReach([op('base')], s).wide).toBe(false);
  });
});
