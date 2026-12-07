/**
 * Site styles' contrast notes: what a colour that is hard to read somewhere says under its row and under the Brand
 * shortcut, the fix it owns before any offer, what an offer costs before it is taken, the "Show all" control's state,
 * and what is said when a colour cannot be measured.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TokenDef } from '@shared/types';
import type { ContrastPair } from '@shared/contrast';
import { getTheme } from '@catalogue/index';

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const NOTES_PATH = '../../src/renderer/src/panels/ContrastNotes';
type Model = { results: unknown[] };
type FlagProps = {
  model: Model;
  tokenId: string;
  onUse: () => void;
  onJump?: () => void;
  onShowAll?: () => void;
  expanded?: boolean;
  controls?: string;
};
let buildContrastModel: (tokens: TokenDef[], pairs: readonly ContrastPair[]) => Model;
let ContrastFlags: FunctionComponent<FlagProps>;
let summaryLead: (failing: Array<{ pair: ContrastPair }>) => string;
let BrandContrast: FunctionComponent<{ model: Model; onUse: () => void; onJump?: () => void }>;

beforeAll(async () => {
  ({ buildContrastModel, ContrastFlags, BrandContrast, summaryLead } = (await import(/* @vite-ignore */ NOTES_PATH)) as {
    summaryLead: typeof summaryLead;
    buildContrastModel: typeof buildContrastModel;
    ContrastFlags: typeof ContrastFlags;
    BrandContrast: typeof BrandContrast;
  });
});

/** Foundation's colours as the app loads them, with the pairs it sets against each other, some recoloured. */
const model = (values: Record<string, string>) => {
  const foundation = getTheme('foundation');
  return buildContrastModel(
    foundation.tokens.map((t) => (t.id in values ? { ...t, value: values[t.id] } : t)),
    foundation.contrastPairs ?? []
  );
};
const noop = () => undefined;
/** The rendered text, tags dropped, as a reader meets it. */
const text = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&#x27;|’/g, "'");
const flags = (m: Model, tokenId: string, extra: Partial<FlagProps> = {}) =>
  renderToStaticMarkup(createElement(ContrastFlags, { model: m, tokenId, onUse: noop, onJump: noop, ...extra }));

describe('the Brand shortcut in Basics', () => {
  const yellow = () =>
    renderToStaticMarkup(createElement(BrandContrast, { model: model({ 'color.brand': '#f4d35e' }), onUse: noop, onJump: noop }));

  it('gives each preview its ratio and, when it fails, the ratio it needs', () => {
    const t = text(yellow());
    expect(t).toContain('1.46:1Needs 4.5:1');
    expect(t).toContain('10.92:1Readable');
  });

  it('offers one fix, the nearest brand shade that makes every button and link readable', () => {
    const html = yellow();
    const t = text(html);
    expect(t).toContain('A darker brand color makes buttons and links readable.');
    // The value it sets is on the button, not only in a tooltip, and the button is neutral, not a second primary.
    expect(html).toMatch(/<button type="button" class="btn btn-sm"[^>]*>.*Darken brand color.*#826a00<\/span><\/button>/);
    expect(html).not.toMatch(/title="#826a00"/);
    // While the brand can be fixed on its own, no second route trades button text for other pairs.
    expect(t).not.toContain('Use dark button text');
  });

  it('keeps its word: the shade it offers leaves Basics readable', () => {
    const t = text(
      renderToStaticMarkup(createElement(BrandContrast, { model: model({ 'color.brand': '#826a00' }), onUse: noop, onJump: noop }))
    );
    expect(t).toContain('Buttons and links are readable');
    expect(t).not.toContain('Needs 4.5:1');
  });

  it('says when brand-coloured links sit on a background that cannot be measured', () => {
    const t = text(
      renderToStaticMarkup(createElement(BrandContrast, { model: model({ 'color.surface': 'currentColor' }), onUse: noop, onJump: noop }))
    );
    // Callout boxes are tinted from cards and panels, so their brand-coloured icons cannot be measured either.
    expect(t).toContain(
      "Links on cards and panels and Brand-colored icons and eyebrows in callout boxes can't be checked until Cards and panels has a plain color."
    );
  });
});

describe('the notes under a colour’s row', () => {
  it('flags the worst case in plain words and points a background’s row to the colour that has the fix', () => {
    const m = model({ 'color.text': '#8d8d8d' });
    // The page, cards and panels, alternate sections and callout boxes.
    // One summary line with the worst case, then the one fix, on the row of the colour it sets.
    expect(text(flags(m, 'color.text'))).toContain('Hard to read in 4 places. Worst: text on alternate sections, 2.89:1.');
    expect(text(flags(m, 'color.text'))).toContain('A darker shade of Primary text makes all of them readable.Darken Primary text#6d6d6d');
    expect(text(flags(m, 'color.surface-alt'))).toContain('Text on alternate sections is hard to read. The fix is on Primary text.');
  });

  it('makes "Show all" a disclosure while the details are closed, and only a jump once they are open', () => {
    const m = model({ 'color.text': '#8d8d8d' });
    const closed = flags(m, 'color.text', { onShowAll: noop, expanded: false, controls: 'detail-1' });
    expect(closed).toMatch(/<button[^>]*aria-expanded="false"[^>]*aria-controls="detail-1"[^>]*>Show all/);
    const open = flags(m, 'color.text', { onShowAll: noop, expanded: true, controls: 'detail-1' });
    expect(open).toContain('See the list below');
    expect(open).not.toContain('aria-expanded');
  });

  it('says only what the checker established when a background cannot be measured', () => {
    const m = model({ 'color.text': '#8d8d8d', 'color.surface': 'currentColor' });
    const t = text(flags(m, 'color.text'));
    // Only the places that could be measured are counted, and the fix promises only those.
    expect(t).toContain('Hard to read in 2 places.');
    expect(t).not.toContain('4 places');
    expect(t).not.toContain('No single');
  });

  it('is not silent about a colour whose only trouble is a pair that cannot be measured', () => {
    const m = model({ 'color.surface': 'currentColor' });
    // Muted text in callout boxes, tinted from cards and panels, is the 1 more.
    expect(text(flags(m, 'color.muted'))).toContain(
      "Muted text on cards and panels and 1 more can't be checked until Cards and panels has a plain color."
    );
    expect(flags(model({}), 'color.muted')).toBe('');
  });
});

describe('the summary lead', () => {
  const pair = (use: string, min: number) => ({ pair: { use, min } as ContrastPair });
  it('says see for outlines only, read for text only, and both for a mix', () => {
    expect(summaryLead([pair('keyboard focus outline', 3), pair('focus ring', 3)])).toBe('Hard to see');
    expect(summaryLead([pair('text on cards', 4.5)])).toBe('Hard to read');
    expect(summaryLead([pair('keyboard focus outline', 3), pair('text on cards', 4.5), pair('text on page', 4.5)])).toBe(
      'Hard to read or see'
    );
  });
});
