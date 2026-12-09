/**
 * Site styles read inside a Style value's CSS text (#4530): the variables each style writes map back to it (a text
 * style's one per metric), references are found with their exact ranges, and the lengths that take a spacing size or a
 * text style's metric accept one, a shift only within its limits.
 */
import { describe, expect, it } from 'vitest';
import { findTokenRefs, hasTokenRefs, metricRefError, tokenRefText, tokenVarIndex } from '@shared/token-refs';
import { STYLE_PROP_MAP, stylePropBindingError, linkedValueError, validateStyleValue } from '@shared/styles';
import type { ProjectState, TokenDef } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { literalTokenUses } from '@engine/tokens';

const tokens = [
  { id: 'space.md', label: 'Medium', group: 'space', value: '1rem' },
  { id: 'space.huge', label: 'Huge', group: 'space', value: '40rem' },
  { id: 'color.brand', label: 'Brand', group: 'color', value: '#1c2742' },
  {
    id: 'text.h1',
    label: 'Heading 1',
    group: 'text',
    value: { family: 'serif', size: '3rem', lineHeight: '1.1', weight: 700, tracking: '-0.01em' }
  }
] as TokenDef[];

describe('site style variables in CSS text', () => {
  const index = tokenVarIndex(tokens);

  it('maps each variable a style writes back to it, a text style once per metric', () => {
    expect(index.get('--so-space-md')).toEqual({ id: 'space.md', group: 'space' });
    expect(index.get('--so-text-h1-size')).toEqual({ id: 'text.h1', group: 'text', metric: 'size' });
    expect(index.get('--so-text-h1-line-height')).toEqual({ id: 'text.h1', group: 'text', metric: 'line-height' });
    // A text style is never read whole by one variable.
    expect(index.has('--so-text-h1')).toBe(false);
  });

  it('leaves out a variable two styles would both write, since no chip could say which it reads', () => {
    const clash = tokenVarIndex([...tokens, { id: 'space-md', label: 'Other', group: 'space', value: '2rem' } as TokenDef]);
    expect(clash.has('--so-space-md')).toBe(false);
    expect(clash.has('--so-color-brand')).toBe(true);
  });

  it('finds each reference with its range, and leaves fallbacks and unknown variables as text', () => {
    const text = 'calc(var(--so-space-md) + var( --so-space-md ) - var(--so-header-offset, 4rem) + var(--so-nope))';
    const refs = findTokenRefs(text, index);
    expect(refs.map((r) => [r.id, text.slice(r.from, r.to)])).toEqual([
      ['space.md', 'var(--so-space-md)'],
      ['space.md', 'var( --so-space-md )']
    ]);
    // The variable's own name is case-sensitive, as CSS reads it.
    expect(hasTokenRefs('var(--SO-SPACE-MD)', index)).toBe(false);
    expect(hasTokenRefs('1rem', index)).toBe(false);
  });

  it('writes the reference a chip stands for', () => {
    expect(tokenRefText('space.md')).toBe('var(--so-space-md)');
    expect(tokenRefText('text.h1', 'size')).toBe('var(--so-text-h1-size)');
  });
});

describe('lengths that take site styles (#4530)', () => {
  it.each(['minWidth', 'height', 'minHeight', 'maxHeight', 'top', 'right', 'bottom', 'left', 'translateX', 'translateY'])(
    '%s takes a spacing size',
    (p) => {
      expect(STYLE_PROP_MAP[p].tokenGroup).toBe('space');
      expect(validateStyleValue(p, { token: 'space.md' })).toBeNull();
      expect(validateStyleValue(p, { token: 'color.brand' })).toMatch(/needs a space token/);
    }
  );

  it("takes a text style's metric by its variable for Size, Line height and Letter spacing", () => {
    expect(STYLE_PROP_MAP.fontSize.tokenMetric).toBe('size');
    expect(STYLE_PROP_MAP.lineHeight.tokenMetric).toBe('line-height');
    expect(STYLE_PROP_MAP.letterSpacing.tokenMetric).toBe('tracking');
    const own = { fontSize: 'size', lineHeight: 'line-height', letterSpacing: 'tracking' } as const;
    for (const [p, m] of Object.entries(own)) {
      expect(validateStyleValue(p, `var(--so-text-h1-${m})`), p).toBeNull();
      // Another metric's variable is not this property's value: a size is no line height.
      for (const other of Object.values(own))
        if (other !== m) expect(validateStyleValue(p, `var(--so-text-h1-${other})`), `${p} ${other}`).toMatch(/not a valid length/);
    }
    expect(validateStyleValue('fontSize', 'calc(var(--so-text-h1-size) * 0.8)')).toBeNull();
    // Anywhere else a bare variable is still not a length: a spacing size is linked whole, or read inside math.
    expect(validateStyleValue('minHeight', 'var(--so-space-md)')).toMatch(/not a valid length/);
    // A variable with something after it is no length.
    expect(validateStyleValue('fontSize', 'var(--so-text-h1-size) 2px')).toMatch(/not a valid length/);
  });

  it("names a text style's metric only for a style the site has, by the property's own metric", () => {
    expect(validateStyleValue('fontSize', 'VAR(--so-text-h1-size)')).toBeNull();
    expect(metricRefError('fontSize', 'var(--so-text-h1-size)', tokens)).toBeNull();
    expect(metricRefError('fontSize', 'VAR(--so-text-h1-size)', tokenVarIndex(tokens))).toBeNull();
    // A variable's name is case-sensitive in CSS: this one is no variable the site writes.
    expect(metricRefError('fontSize', 'var(--SO-TEXT-H1-SIZE)', tokens)).toMatch(/has no text style/);
    expect(metricRefError('fontSize', 'var(--so-text-missing-size)', tokens)).toMatch(
      /has no text style that writes --so-text-missing-size/
    );
    expect(metricRefError('lineHeight', 'var(--so-text-h1-size)', tokens)).toMatch(/line height/);
    // Math around it, a literal, or a property with no metric is not its business.
    expect(metricRefError('fontSize', 'calc(var(--so-text-missing-size) * 2)', tokens)).toBeNull();
    expect(metricRefError('fontSize', '2rem', tokens)).toBeNull();
    expect(metricRefError('minHeight', 'var(--so-text-missing-size)', tokens)).toBeNull();
  });

  it('takes a reference as an offset’s value', () => {
    expect(validateStyleValue('top', 'calc(var(--so-space-md) + 1rem)')).toBeNull();
    expect(validateStyleValue('top', 'calc(var(--so-header-offset, 4.5rem) + 1.5rem)')).toBeNull();
  });

  it('lets a shift follow only a spacing size within its limits, and never a component property', () => {
    expect(linkedValueError(tokens, 'translateX', { token: 'space.md' })).toBeNull();
    expect(linkedValueError(tokens, 'translateY', { token: 'space.huge' })).toMatch(/at most 500px/);
    expect(linkedValueError(tokens, 'paddingBlock', { token: 'space.huge' })).toBeNull();
    // A shift's typed value keeps its own limits.
    expect(validateStyleValue('translateX', 'var(--so-space-md)')).toMatch(/not a valid shift/);
    expect(stylePropBindingError('translateX', 'gap', { type: 'token', tokenGroup: 'space' })).toMatch(
      /cannot follow a component property/
    );
    expect(stylePropBindingError('top', 'gap', { type: 'token', tokenGroup: 'space' })).toMatch(/cannot follow a component property/);
    expect(stylePropBindingError('minHeight', 'gap', { type: 'token', tokenGroup: 'space' })).toBeNull();
  });

  it('never lets a size that cannot be negative follow a negative spacing size', () => {
    const neg = [...tokens, { id: 'space.pull', label: 'Pull', group: 'space', value: '-1rem' }] as TokenDef[];
    expect(linkedValueError(neg, 'minHeight', { token: 'space.pull' })).toMatch(/cannot be negative/);
    expect(linkedValueError(neg, 'translateX', { token: 'space.pull' })).toBeNull();
  });
});

describe('site styles in a document (#4530)', () => {
  const setup = () => {
    const s: ProjectState = createStarterState('business', 'Token refs', false);
    const page = s.pages[s.site.homePageId];
    page.nodes.n_box = { id: 'n_box', kind: 'text', tag: 'p', text: 'x' };
    page.rootIds.push('n_box');
    return s;
  };
  const style = (s: ProjectState, property: string, value: unknown) =>
    applyOperations(s, [
      { type: 'node.setStyle', owner: { kind: 'page', id: s.site.homePageId }, nodeId: 'n_box', scope: 'base', property, value } as never
    ]);

  it('saves a shift that follows a small spacing size, and refuses one past its limits', () => {
    const s = setup();
    s.tokens.custom.push({ id: 'space.custom-huge', label: 'Huge', group: 'space', value: '900px' } as never);
    s.tokens.custom.push({ id: 'space.custom-nudge', label: 'Nudge', group: 'space', value: '4px' } as never);
    const ok = style(s, 'translateY', { token: 'space.custom-nudge' });
    expect(ok.state.pages[s.site.homePageId].nodes.n_box.styles?.base?.translateY).toEqual({ token: 'space.custom-nudge' });
    expect(() => style(s, 'translateY', { token: 'space.custom-huge' })).toThrow(/at most 500px/);
    // Nor can the style it follows grow past them later: the change names where it is used.
    expect(() => applyOperations(ok.state, [{ type: 'token.set', tokenId: 'space.custom-nudge', value: '900px' } as never])).toThrow(
      /at most 500px.*It is used in/
    );
    expect(
      applyOperations(ok.state, [{ type: 'token.set', tokenId: 'space.custom-nudge', value: '8px' } as never]).state.tokens.custom.find(
        (t) => t.id === 'space.custom-nudge'
      )?.value
    ).toBe('8px');
  });

  it('refuses only an edit that takes a link past its limits, not one beside a link already past them', () => {
    const s = setup();
    s.tokens.custom.push({ id: 'space.custom-huge', label: 'Huge', group: 'space', value: '900px' } as never);
    s.tokens.custom.push({ id: 'space.custom-alias', label: 'Alias', group: 'space', value: { token: 'space.custom-nudge' } } as never);
    s.tokens.custom.push({ id: 'space.custom-nudge', label: 'Nudge', group: 'space', value: '4px' } as never);
    // A hand-edited document already past the limit, which the edits themselves would refuse.
    s.pages[s.site.homePageId].nodes.n_box.styles = {
      base: { translateY: { token: 'space.custom-huge' }, translateX: { token: 'space.custom-alias' } }
    } as never;
    expect(() => applyOperations(s, [{ type: 'token.set', tokenId: 'space.custom-nudge', value: '8px' } as never])).not.toThrow();
    // Through a style that follows it, a change still reaches the shift.
    expect(() => applyOperations(s, [{ type: 'token.set', tokenId: 'space.custom-nudge', value: '600px' } as never])).toThrow(
      /at most 500px.*It is used in/
    );
  });

  it("refuses resetting a theme style to a default past a shift's limits", () => {
    const s = setup();
    const id = 'space.section';
    const set = applyOperations(s, [{ type: 'token.set', tokenId: id, value: '4px' } as never]).state;
    const linked = style(set, 'translateY', { token: id }).state;
    expect(() => applyOperations(linked, [{ type: 'token.set', tokenId: id, value: null } as never])).toThrow(/It is used in/);
  });

  it('never brings back a starting shift whose style has grown past its limits', () => {
    const s = setup();
    s.tokens.custom.push({ id: 'space.custom-nudge', label: 'Nudge', group: 'space', value: '4px' } as never);
    const node = s.pages[s.site.homePageId].nodes.n_box as { startStyles?: unknown; styles?: unknown };
    node.startStyles = { base: { translateY: { token: 'space.custom-nudge' } } };
    node.styles = { base: { translateY: '0' } };
    const grown = applyOperations(s, [{ type: 'token.set', tokenId: 'space.custom-nudge', value: '900px' } as never]).state;
    const reset = applyOperations(grown, [
      { type: 'node.resetStyles', owner: { kind: 'page', id: s.site.homePageId }, nodeId: 'n_box' } as never
    ]).state;
    const after = reset.pages[s.site.homePageId].nodes.n_box as { styles?: { base?: Record<string, unknown> } };
    expect(after.styles?.base?.translateY).toBeUndefined();
  });

  it("refuses a text style's metric variable the site doesn't have", () => {
    const s = setup();
    expect(() => style(s, 'fontSize', 'var(--so-text-nothing-size)')).toThrow(/has no text style that writes --so-text-nothing-size/);
    expect(() => style(s, 'fontSize', 'var(--so-text-h1-size)')).not.toThrow();
  });

  it("finds a custom text style read one metric at a time, so it can't be removed from under it", () => {
    const s = setup();
    s.tokens.custom.push({
      id: 'text.custom-lead',
      label: 'Lead',
      group: 'text',
      value: { family: 'serif', size: '1.4rem', lineHeight: '1.4', weight: 400, tracking: '0' }
    } as never);
    const next = style(s, 'fontSize', 'calc(var(--so-text-custom-lead-size) * 0.9)').state;
    expect(literalTokenUses(next, 'text.custom-lead')).toEqual([next.pages[next.site.homePageId].title]);
    expect(() => applyOperations(next, [{ type: 'token.remove', tokenId: 'text.custom-lead' } as never])).toThrow(/written into/);
  });
});
