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
import { elementContrastPairs } from '@shared/element-defaults';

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
let ContrastDetail: FunctionComponent<{ model: Model; tokenId: string }>;
let ContrastFix: FunctionComponent<{ model: Model; tokenId: string; onUse: () => void; onJump?: () => void }>;
let contrastOwners: (model: Model) => Map<string, Array<{ pair: ContrastPair }>>;

beforeAll(async () => {
  ({ buildContrastModel, ContrastFlags, BrandContrast, ContrastDetail, ContrastFix, contrastOwners, summaryLead } = (await import(
    /* @vite-ignore */ NOTES_PATH
  )) as {
    ContrastDetail: typeof ContrastDetail;
    ContrastFix: typeof ContrastFix;
    contrastOwners: typeof contrastOwners;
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

  it('offers the nearest brand shade that makes every button and link readable first', () => {
    const html = yellow();
    const t = text(html);
    expect(t).toContain('A darker brand color makes buttons and links readable.');
    // The value it sets is on the button, not only in a tooltip, and the button is neutral, not a second primary.
    expect(html).toMatch(/<button type="button" class="btn btn-sm"[^>]*>.*Darken brand color.*#826a00<\/span><\/button>/);
    expect(html).not.toMatch(/title="#826a00"/);
    // The shade comes first: it is the only change that fixes links too.
    expect(t.indexOf('Darken brand color')).toBeLessThan(t.indexOf('Use dark button text'));
  });

  it('offers a readable button text beside the darker brand, for a brand that has to keep its value (#4181)', () => {
    const html = renderToStaticMarkup(
      createElement(BrandContrast, { model: model({ 'color.brand': '#E07A5F' }), onUse: noop, onJump: noop })
    );
    const t = text(html);
    expect(t).toContain('A darker brand color makes buttons and links readable.');
    expect(html).toMatch(/Darken brand color.*#b04f36/);
    // Second, the way through that keeps the brand: what it fixes and breaks, then what a darker brand would have fixed.
    expect(t).toContain(
      'To keep the brand color as it is: dark text fixes button text, but makes button text on hover and light button text (at rest and on hover) hard to read. Brand-colored links, icons and eyebrows stay hard to read.'
    );
    expect(html).toMatch(/<button type="button" class="btn btn-sm"[^>]*>.*Use dark button text.*#14181a<\/span><\/button>/);
    expect(t.indexOf('Darken brand color')).toBeLessThan(t.indexOf('Use dark button text'));
  });

  it('names only what the brand colour still leaves hard to read', () => {
    const say = (values: Record<string, string>) =>
      text(renderToStaticMarkup(createElement(BrandContrast, { model: model(values), onUse: noop, onJump: noop })));
    // Grey text on a mid blue: the button fails, but blue links read everywhere, so nothing is said to stay.
    const blue = { 'color.brand': '#2f6db5', 'color.on-brand': '#d0d0d0' };
    expect(say(blue)).toContain('To keep the brand color as it is: white text fixes button text.Aa');
    expect(say(blue)).not.toContain('stay hard to read');
    // On a grey alternate section the links fail too, and only they are named.
    expect(say({ ...blue, 'color.surface-alt': '#c8c8c8' })).toContain(
      'To keep the brand color as it is: white text fixes button text. Brand-colored links stay hard to read.'
    );
  });

  it('offers nothing beside the darker brand once the button already reads', () => {
    // Links on the beige alternate sections want a darker brand; white text on the brand reads.
    const t = text(
      renderToStaticMarkup(
        createElement(BrandContrast, {
          model: model({ 'color.brand': '#8f1d3f', 'color.surface-alt': '#c0b498' }),
          onUse: noop,
          onJump: noop
        })
      )
    );
    expect(t).toContain('Darken brand color#88153a');
    expect(t).not.toContain('To keep the brand color as it is');
  });

  it('offers to keep the brand only with a fix for the button that leaves the brand alone', () => {
    // A theme whose page links take Accent, which a suggestion could change: that offer fixes no button.
    const foundation = getTheme('foundation');
    const pairs = (foundation.contrastPairs ?? []).map((p) =>
      p.id === 'brand-text-background' ? { ...p, fg: 'color.accent', fixable: true } : p
    );
    const m = buildContrastModel(
      foundation.tokens.map((t) =>
        t.id === 'color.brand' ? { ...t, value: '#E07A5F' } : t.id === 'color.accent' ? { ...t, value: '#f4d35e' } : t
      ),
      pairs
    );
    const t = text(renderToStaticMarkup(createElement(BrandContrast, { model: m, onUse: noop, onJump: noop })));
    expect(t).toContain('Darken brand color');
    expect(t.match(/To keep the brand color as it is/g)).toHaveLength(1);
    expect(t).toContain('To keep the brand color as it is: dark text fixes button text');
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
    // The secondary button, the text until it has colours of its own, given them: only the text fails.
    const m = model({ 'color.text': '#8d8d8d', 'color.button-secondary': '#000000', 'color.button-secondary-edge': '#000000' });
    // The page, cards and panels, alternate sections and callout boxes.
    // One summary line with the worst case, then the one fix, on the row of the colour it sets.
    expect(text(flags(m, 'color.text'))).toContain('Hard to read in 4 places. Worst: text on alternate sections, 2.89:1.');
    expect(text(flags(m, 'color.text'))).toContain('A darker shade of Primary text makes all of them readable.Darken Primary text#6d6d6d');
    expect(text(flags(m, 'color.surface-alt'))).toContain('Text on alternate sections is hard to read. The fix is on Primary text.');
    // Untouched, the secondary button follows Primary text: its hover counts on Primary text's row, and its shade fixes
    // it too. Its edges are held to their own 3:1, which no shade of the text is asked to reach: they are the edge's.
    const untouched = model({ 'color.text': '#8d8d8d' });
    expect(text(flags(untouched, 'color.text'))).toContain(
      'Hard to read in 7 places. Worst: secondary button text on hover on alternate sections, 2.74:1.'
    );
    expect(text(flags(untouched, 'color.text'))).toContain(
      'A darker shade of Primary text makes all of them readable.Darken Primary text#676767'
    );
    expect(text(flags(untouched, 'color.button-secondary-edge'))).toMatch(/Secondary button edges on alternate sections/);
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
    // The secondary button given colours of its own, so it does not follow Primary text into the count.
    const m = model({
      'color.text': '#8d8d8d',
      'color.surface': 'currentColor',
      'color.button-secondary': '#000000',
      'color.button-secondary-edge': '#000000'
    });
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

describe('a colour’s row in Colors', () => {
  it('leaves the contrast the site’s element defaults make to Elements: not flagged, listed or promised a shade', () => {
    const foundation = getTheme('foundation');
    // Paragraphs in the page's own background colour: unreadable, and said in Elements.
    const own = elementContrastPairs({ elementDefaults: { p: { color: { token: 'color.background' } } } }, foundation.tokens);
    expect(own).toHaveLength(1);
    const m = buildContrastModel(foundation.tokens, [...(foundation.contrastPairs ?? []), ...own]);
    const row = text(flags(m, 'color.background'));
    const detail = text(renderToStaticMarkup(createElement(ContrastDetail, { model: m, tokenId: 'color.background' })));
    expect(detail).toContain('Contrast where it is used');
    for (const said of [row, detail]) expect(said).not.toContain(own[0].use);
  });
});

describe('a colour’s picker in Colors (#6742)', () => {
  const fix = (m: Model, tokenId: string) =>
    text(renderToStaticMarkup(createElement(ContrastFix, { model: m, tokenId, onUse: noop, onJump: noop })));

  it('says a problem once, on the colour whose shade fixes it, never on the colours it touches', () => {
    const m = model({ 'color.brand': '#f4d35e' });
    const owners = contrastOwners(m);
    // Brand's darker shade fixes the button text on it and the links in it: Brand owns them all.
    expect([...owners.keys()]).toEqual(['color.brand']);
    const t = fix(m, 'color.brand');
    expect(t).toMatch(/hard to read/i);
    expect(t).toContain('Darken Brand');
    expect(t).toContain('#826a00');
    // One plain sentence: the ratios are in the fold, under the fix.
    expect(t).not.toMatch(/\d:1/);
    expect(fix(m, 'color.on-brand')).toBe('');
    expect(fix(m, 'color.background')).toBe('');
  });

  it('puts the text on several backgrounds under the text colour, in one sentence', () => {
    const m = model({ 'color.text': '#8d8d8d', 'color.button-secondary': '#000000', 'color.button-secondary-edge': '#000000' });
    expect([...contrastOwners(m).keys()]).toEqual(['color.text']);
    const t = fix(m, 'color.text');
    expect(t).toContain('Text is hard to read in 4 places.');
    expect(t).toContain('Darken Primary text#6d6d6d');
    expect(t).not.toMatch(/\d:1/);
    expect(fix(m, 'color.surface-alt')).toBe('');
  });

  it('says nothing for a palette that reads everywhere', () => {
    const m = model({});
    expect(contrastOwners(m).size).toBe(0);
    for (const id of ['color.brand', 'color.text', 'color.background']) expect(fix(m, id)).toBe('');
  });

  it('leaves a pair an element default makes to Elements', () => {
    const foundation = getTheme('foundation');
    const own = elementContrastPairs({ elementDefaults: { p: { color: { token: 'color.background' } } } }, foundation.tokens);
    const m = buildContrastModel(foundation.tokens, [...(foundation.contrastPairs ?? []), ...own]);
    expect(contrastOwners(m).size).toBe(0);
  });

  it('gives the text colour the pairs a secondary button takes from the text around it, so its shade is offered once', () => {
    // Foundation's secondary button follows the surrounding text (currentColor): Primary text's shade fixes it too.
    const m = model({ 'color.text': '#8d8d8d' });
    const owners = contrastOwners(m);
    // The button's hover pairs go with Primary text; only its edge, a faint mix of the text, is its own to change.
    expect(owners.has('color.button-secondary')).toBe(false);
    expect(owners.get('color.text')!.map((r) => r.pair.id)).toEqual(
      expect.arrayContaining(['text-background', 'secondary-button-hover-background', 'secondary-button-hover-surface'])
    );
    expect(fix(m, 'color.text')).toContain('Darken Primary text');
    expect(fix(m, 'color.button-secondary')).toBe('');
  });

  it('sends a colour linked to its own background to its link, not to the background it follows', () => {
    const m = model({ 'color.error': { token: 'color.background' } as unknown as string });
    const owners = contrastOwners(m);
    // Every pair Errors fails is said on Errors, the link to break; none on the background it follows.
    expect([...owners.keys()]).toEqual(['color.error']);
    expect(owners.get('color.error')!.length).toBe(6);
    const t = fix(m, 'color.error');
    expect(t).toMatch(/It and Background come to the same color through a link/);
    expect(t).toContain('Choose its own color in Link to');
  });

  it('only ever puts a problem on a colour Colors lists', () => {
    const foundation = getTheme('foundation');
    const base = foundation.tokens.find((t) => t.id === 'color.muted')!;
    const stroke = { ...base, id: 'border.stroke', group: 'border', label: 'Stroke', value: '#eeeeee' } as TokenDef;
    const pair: ContrastPair = {
      id: 'stroke-page',
      use: 'Strokes on the page',
      fg: 'border.stroke',
      bg: 'color.background',
      state: 'rest',
      group: 'stroke'
    };
    const m = buildContrastModel([...foundation.tokens, stroke], [pair]);
    const owners = contrastOwners(m);
    expect(owners.size).toBe(1);
    expect(owners.has('border.stroke')).toBe(false);
    expect([...owners.keys()][0]).toMatch(/^color\./);
    // Its picker says what to do, not the problem alone.
    expect(fix(m, [...owners.keys()][0])).toMatch(/Darken|Lighten|Move .* further from/);
  });

  it('sends a background that follows the text on it to its own link, naming the text', () => {
    const m = model({ 'color.background': { token: 'color.text' } as unknown as string });
    const owners = contrastOwners(m);
    expect(owners.get('color.background')!.map((r) => r.pair.id)).toContain('text-background');
    expect(owners.get('color.text')?.some((r) => r.pair.id === 'text-background') ?? false).toBe(false);
    expect(fix(m, 'color.background')).toMatch(
      /It and Primary text come to the same color through a link\. Choose its own color in Link to\./
    );
  });

  it('never ties text to a tint that barely shows in its background', () => {
    // The callout is 6% Brand over Cards: Brand following Primary text is no reason the text is hard to read there.
    const m = model({ 'color.text': '#222222', 'color.surface': '#333333', 'color.brand': { token: 'color.text' } as unknown as string });
    const callout = [...contrastOwners(m)].find(([, rs]) => rs.some((r) => r.pair.id === 'callout-text'));
    expect(callout).toBeDefined();
    expect(callout![0]).not.toBe('color.brand');
    expect(fix(m, 'color.brand')).not.toMatch(/come to the same color/);
  });

  it('says nothing in Colors of a pair drawn with no colour it lists', () => {
    const foundation = getTheme('foundation');
    const base = foundation.tokens.find((t) => t.id === 'color.muted')!;
    const stroke = { ...base, id: 'border.stroke', group: 'border', label: 'Stroke', value: '#f4f4f4' } as TokenDef;
    const ground = { ...base, id: 'border.ground', group: 'border', label: 'Ground', value: '#ffffff' } as TokenDef;
    const pair: ContrastPair = {
      id: 'stroke-ground',
      use: 'Strokes on the ground',
      fg: 'border.stroke',
      bg: 'border.ground',
      state: 'rest',
      group: 'stroke'
    };
    expect(contrastOwners(buildContrastModel([...foundation.tokens, stroke, ground], [pair])).size).toBe(0);
  });

  it('ties text to a background’s main colour when both its colours follow the text', () => {
    // Brand and Cards both follow Primary text: the callout (6% Brand over Cards) parts from the text only by Cards.
    const link = { token: 'color.text' } as unknown as string;
    const m = model({ 'color.text': '#000000', 'color.brand': link, 'color.surface': link });
    const callout = [...contrastOwners(m)].find(([, rs]) => rs.some((r) => r.pair.id === 'callout-text'));
    expect(callout?.[0]).toBe('color.surface');
  });

  it('ties text to the smaller colour of its background when the main one is the text’s own', () => {
    // A ground of 51% Ink and 49% Tint, with Tint following Ink: only Tint's own colour parts them.
    const foundation = getTheme('foundation');
    const base = foundation.tokens.find((t) => t.id === 'color.muted')!;
    const ink = { ...base, id: 'color.ink', label: 'Ink', value: '#000000' } as TokenDef;
    const tint = { ...base, id: 'color.tint', label: 'Tint', value: { token: 'color.ink' } } as unknown as TokenDef;
    const pair: ContrastPair = {
      id: 'ink-tint',
      use: 'Ink on tint',
      fg: 'color.ink',
      bg: { mix: ['color.ink', 51, 'color.tint'] },
      state: 'rest',
      group: 'ink'
    };
    const m = buildContrastModel([...foundation.tokens, ink, tint], [pair]);
    expect([...contrastOwners(m).keys()]).toEqual(['color.tint']);
    expect(fix(m, 'color.tint')).toMatch(/It and Ink come to the same color through a link/);
  });

  it('still says what to do about a pair a text offer leaves failing', () => {
    const foundation = getTheme('foundation');
    const base = foundation.tokens.find((t) => t.id === 'color.muted')!;
    const ink = { ...base, id: 'color.ink', label: 'Ink', value: '#777777' } as TokenDef;
    const pairs: ContrastPair[] = [
      { id: 'ink-page', use: 'Ink on the page', fg: 'color.ink', bg: 'color.background', state: 'rest', group: 'ink' },
      {
        id: 'ink-dark',
        use: 'Ink in dark sections',
        fg: 'color.ink',
        bg: 'color.inverse',
        state: 'rest',
        group: 'ink-dark',
        fixable: false,
        min: 7
      },
      { id: 'grounds', use: 'Page text on dark', fg: 'color.background', bg: 'color.inverse', state: 'rest', group: 'grounds' }
    ];
    const m = buildContrastModel([...foundation.tokens, ink], pairs);
    const owned = contrastOwners(m).get('color.ink') ?? [];
    expect(owned.map((r) => r.pair.id).sort()).toEqual(['ink-dark', 'ink-page']);
    const t = fix(m, 'color.ink');
    // The dark-section pair no text offer fixes still gets its way: lighten Ink.
    expect(t).toMatch(/lighter|lighten/i);
  });
});
