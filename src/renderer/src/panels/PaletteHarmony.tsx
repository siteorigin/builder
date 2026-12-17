import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { CircleCheck, CircleHelp, Moon, Sun, TriangleAlert } from 'lucide-react';
import type { ColorSchemeMode, TokenDef, TokensDoc } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { deriveDarkPalette, resolvedCss, withDarkPalette, type PaletteScheme } from '@shared/color-scheme';
import { evaluatePairs, isFailing, relativeLuminance, type ContrastPair, type PairResult } from '@shared/contrast';
import { parseColor } from '@shared/color';
import {
  PALETTE_MOODS,
  PALETTE_MOOD_INFO,
  darkPins,
  harmonizePalette,
  paletteChanges,
  paletteSeed,
  type PaletteHarmony as Harmony,
  type PaletteMood,
  type PaletteRole
} from '@shared/palette';
import { commitOps, toast, undoAction } from '../store';
import { ChoiceField, Segmented } from '../components/ui';
import { Disclosure } from '../components/Disclosure';
import { Tooltip } from '../components/Tooltip';

/** The colours the lists name, in the order an owner reads a page: grounds, text, the brand, dark sections. */
const SHOWN: Array<[PaletteRole, string]> = [
  ['color.background', 'Background'],
  ['color.surface', 'Cards'],
  ['color.surface-alt', 'Alternate'],
  ['color.border', 'Border'],
  ['color.text', 'Text'],
  ['color.muted', 'Muted text'],
  ['color.brand', 'Brand'],
  ['color.brand-strong', 'Brand (strong)'],
  ['color.on-brand', 'Text on brand'],
  ['color.accent', 'Accent'],
  ['color.inverse', 'Dark sections'],
  ['color.on-inverse', 'Text on dark'],
  ['color.focus', 'Focus outline'],
  ['color.error', 'Errors'],
  ['color.error-on-inverse', 'Errors on dark']
];

/** Which palettes the next step replaces, on a site with light and dark colors. */
export type PaletteScope = 'light' | 'both' | 'dark';

/** The site's fonts and words, so every example reads as this site rather than a specimen. */
export interface SiteLook {
  name: string;
  /** A line of the site's own words, if it has any. */
  line: string;
  /** CSS font stacks the editor can draw: the site's display and body fonts. */
  display: string;
  body: string;
}

type Palette = readonly TokenDef[];

const luminance = (hex: string) => relativeLuminance(parseColor(hex)!);

/** A colour as the page shows it: links followed. */
const css = (tokens: Palette, id: string) => resolvedCss(tokens, id) ?? undefined;

/** Whether two colours show the same: the same CSS, or two spellings of one colour (#8BC6B5 and #8bc6b5). */
function same(x: string | undefined, y: string | undefined): boolean {
  if (x === y) return true;
  const [p, q] = [x ? parseColor(x) : null, y ? parseColor(y) : null];
  return !!p && !!q && p.r === q.r && p.g === q.g && p.b === q.b && p.a === q.a;
}

/** The colours two palettes show differently: every colour the site has, the lists' own first, in their order. */
function differing(a: Palette, b: Palette): string[] {
  const order = new Map(SHOWN.map(([id], i) => [id as string, i]));
  return a
    .filter((t) => t.group === 'color' && !same(css(a, t.id), css(b, t.id)))
    .map((t) => t.id)
    .sort((x, y) => (order.get(x) ?? SHOWN.length) - (order.get(y) ?? SHOWN.length));
}

/** How a palette reads, said in a few words: hard to read in places, readable, or not (wholly) checked. */
function readability(results: readonly PairResult[]): { icon: 'pass' | 'fail' | 'unknown'; text: string } {
  const failing = results.filter(isFailing).length;
  const unknown = results.filter((r) => r.status === 'unknown').length;
  const unchecked = unknown ? `${unknown} can’t be checked` : '';
  if (failing)
    return { icon: 'fail', text: `Hard to read in ${failing} ${failing === 1 ? 'place' : 'places'}${unchecked ? `; ${unchecked}` : ''}` };
  if (!results.length) return { icon: 'unknown', text: 'Nothing to check' };
  if (unknown === results.length) return { icon: 'unknown', text: 'Can’t be checked' };
  // Readable only where it was checked: said with the question mark, never the check, while some pairs went unchecked.
  return unknown ? { icon: 'unknown', text: `Readable where checked; ${unchecked}` } : { icon: 'pass', text: 'Readable' };
}

function Readability({ results, id }: { results: readonly PairResult[]; id?: string }) {
  const v = readability(results);
  const Icon = v.icon === 'pass' ? CircleCheck : v.icon === 'fail' ? TriangleAlert : CircleHelp;
  return (
    <span className={`ss-harmony-verdict ${v.icon}`} id={id}>
      <Icon aria-hidden="true" />
      {v.text}
    </span>
  );
}

type SpecimenSize = 'card' | 'pair' | 'wide';

/**
 * A small page of the site drawn in a palette: its name in its display font over a card, a few of its own words, its
 * button and link, an alternate band, and (larger sizes) a dark section. The words wrap at the drawing's real width and
 * stop at a whole line (SiteStyles.css), so none is cut or dotted. A drawing only: what it shows is said in text.
 */
function Specimen({ tokens, look, size }: { tokens: Palette; look: SiteLook; size: SpecimenSize }) {
  const c = (id: string) => css(tokens, id);
  const page: CSSProperties = { background: c('color.background'), color: c('color.text'), fontFamily: look.body };
  return (
    <span className={`ss-specimen ${size}`} style={page} aria-hidden="true">
      <span className="ss-specimen-card" style={{ background: c('color.surface'), boxShadow: `0 0 0 1px ${c('color.border')}` }}>
        <span className="ss-specimen-name" style={{ fontFamily: look.display }}>
          {look.name}
        </span>
        <span className="ss-specimen-line" style={{ color: c('color.muted') }}>
          {look.line}
        </span>
        <span className="ss-specimen-actions">
          <span className="ss-specimen-btn" style={{ background: c('color.brand'), color: c('color.on-brand') }}>
            Contact
          </span>
          <span className="ss-specimen-link" style={{ color: c('color.brand') }}>
            About
          </span>
        </span>
      </span>
      <span className="ss-specimen-band" style={{ background: c('color.surface-alt') }} />
      {size !== 'card' && (
        <span className="ss-specimen-dark" style={{ background: c('color.inverse'), color: c('color.on-inverse') }}>
          <span>Footer</span>
          <span style={{ color: c('color.accent') }}>Accent</span>
        </span>
      )}
    </span>
  );
}

/** One example: which palette it is and whether it is new, the drawing, and how it reads, directly under it. */
function Example({
  label,
  scheme,
  tokens,
  results,
  look,
  size,
  verdictId
}: {
  label: string;
  scheme: PaletteScheme;
  tokens: Palette;
  results: readonly PairResult[];
  look: SiteLook;
  size: SpecimenSize;
  verdictId?: string;
}) {
  const Icon = scheme === 'dark' ? Moon : Sun;
  return (
    <figure className="ss-harmony-example">
      <figcaption>
        <Icon aria-hidden="true" />
        {label}
      </figcaption>
      <Specimen tokens={tokens} look={look} size={size} />
      <Readability results={results} id={verdictId} />
    </figure>
  );
}

/** Colours as they are now and as they would be: `old → new`, each a swatch, its values said to a screen reader. */
function Changes({
  ids,
  from,
  to,
  label,
  names
}: {
  ids: string[];
  from: Palette;
  to: Palette;
  label: string;
  names: (id: string) => string;
}) {
  return (
    <ul className="ss-harmony-diff" aria-label={label}>
      {ids.map((id) => (
        <li key={id}>
          <span className="ss-harmony-diff-name">{names(id)}</span>
          <span className="ss-chip" style={{ background: css(from, id) }} aria-hidden="true" />
          <span className="sr-only"> {css(from, id)} becomes</span>
          <span className="ss-harmony-diff-to" aria-hidden="true">
            →
          </span>
          <span className="ss-chip" style={{ background: css(to, id) }} aria-hidden="true" />
          <span className="sr-only"> {css(to, id)}</span>
        </li>
      ))}
    </ul>
  );
}

const apply = (tokens: Palette, changes: Array<[string, string]>): TokenDef[] =>
  tokens.map((t) => {
    const hit = changes.find(([id]) => id === t.id);
    return hit ? { ...t, value: hit[1] } : t;
  });

/**
 * A whole palette made from the brand colour, the same one the AI makes with a palette mood (src/shared/palette.ts),
 * and on a site with light and dark colors, the pair it makes. The moods are compared as small pages of the site in its
 * own fonts and words; the one chosen is drawn larger, light beside dark, each named by whether it is new and with how
 * it reads, and beside the dark colors the site has now when the step would leave others. One button makes it, said
 * first in what it replaces, as one step with one Undo. It works the same whichever palette Colors shows: the light and
 * dark switch only decides what the rows edit. Remaking the dark colors from the light ones lives here too, and needs no
 * brand to make a palette from.
 */
export function PaletteHarmony({
  tokens,
  pairs,
  themeTokens,
  themePairs,
  darkOverrides,
  darkPending,
  mode,
  revision,
  shown,
  look,
  request,
  onBrand
}: {
  /** The site's light colours, effective. */
  tokens: TokenDef[];
  /** Every pair checked: the theme's and the element defaults'. */
  pairs: readonly ContrastPair[];
  /** The theme's own colours and pairs, which a dark palette is made against (as the engine makes it). */
  themeTokens: readonly TokenDef[];
  themePairs: readonly ContrastPair[];
  darkOverrides: TokensDoc['darkOverrides'];
  darkPending: boolean;
  mode: ColorSchemeMode;
  revision: number;
  /** The palette Colors shows: where a first visit starts its choice of what to replace. */
  shown: PaletteScheme;
  look: SiteLook;
  /** A way in from elsewhere in Colors, asking for one scope: honoured each time its count changes. */
  request?: { scope: PaletteScope; n: number };
  /** To the Brand row, where the colour a palette is made from is changed. */
  onBrand: () => void;
}) {
  const uid = useId();
  const dual = mode !== 'single';
  const seed = useMemo(() => paletteSeed(tokens), [tokens]);
  // Every mood at once: the cards compare them, so each is made, not just the one chosen.
  const made = useMemo(
    () =>
      seed
        ? (Object.fromEntries(PALETTE_MOODS.map((m) => [m, harmonizePalette({ brand: seed, mood: m, tokens, pairs })])) as Record<
            PaletteMood,
            Harmony
          >)
        : null,
    [seed, tokens, pairs]
  );
  // Opens on the mood the site already uses, if it uses one, so the panel does not offer to replace it with Neutral.
  const [mood, setMood] = useState<PaletteMood>(
    () => (made && PALETTE_MOODS.find((m) => !paletteChanges(tokens, made[m].values).length)) || 'neutral'
  );
  // From the dark colors, the step that matters is the dark one: what a first look there offers to replace.
  const [chosenScope, setScope] = useState<PaletteScope>(() => (shown === 'dark' ? 'dark' : 'light'));
  // With no brand to make a palette from, remaking the dark colors is the only step there is.
  const scope: PaletteScope = made ? chosenScope : 'dark';
  const group = useRef<HTMLDivElement>(null);
  const asked = useRef(request?.n ?? 0);
  useEffect(() => {
    if (!request || request.n === asked.current) return;
    asked.current = request.n;
    setScope(request.scope);
    requestAnimationFrame(() => group.current?.querySelector<HTMLElement>('.ss-harmony-scope [aria-checked="true"]')?.focus());
  }, [request]);

  // The dark colours as the engine would make them from a light palette (token.setColorScheme with regenerate),
  // colours only staged for a first one kept as they are.
  const staged = darkPending && darkOverrides && typeof darkOverrides === 'object' ? darkOverrides : null;
  const makeDark = (light: Palette) => withDarkPalette([...light], { ...deriveDarkPalette(light, themeTokens, themePairs), ...staged });
  const darkNow = useMemo(() => (dual ? withDarkPalette([...tokens], darkOverrides) : null), [dual, tokens, darkOverrides]);
  // The dark colours that differ from ones made fresh from the light colours now: the site's own, which a remake replaces.
  const remadeNow = useMemo(
    () => (dual ? makeDark(tokens) : null),
    [dual, tokens, themeTokens, themePairs, staged] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const ownDark = useMemo(() => (darkNow && remadeNow ? differing(darkNow, remadeNow) : []), [darkNow, remadeNow]);

  const palette = made?.[mood] ?? null;
  const lightMoves = !!palette && (!dual || scope !== 'dark');
  const darkMoves = dual && scope !== 'light';
  // The light colours the step saves: only what the site does not show already, so a colour that follows another keeps
  // following it, and the light palette drawn is exactly the one saved.
  const changes = useMemo(() => (lightMoves ? paletteChanges(tokens, palette!.values) : []), [lightMoves, palette, tokens]);
  const lightAfter = useMemo(() => apply(tokens, changes), [tokens, changes]);
  const pins = useMemo(
    () =>
      dual && scope === 'light'
        ? darkPins(
            tokens,
            darkOverrides,
            changes.map(([id]) => id)
          )
        : [],
    [dual, scope, tokens, darkOverrides, changes]
  );
  // The dark palette the step leaves, and the other one beside it: made to match, or the site's own now.
  const darkAfter = useMemo(() => {
    if (!dual) return null;
    if (scope === 'light') {
      const own = darkOverrides && typeof darkOverrides === 'object' ? darkOverrides : {};
      return withDarkPalette([...lightAfter], { ...own, ...Object.fromEntries(pins) });
    }
    return scope === 'dark' ? remadeNow! : makeDark(lightAfter);
  }, [dual, scope, lightAfter, pins, darkOverrides, remadeNow]); // eslint-disable-line react-hooks/exhaustive-deps
  const darkOther = useMemo(
    () => (!dual ? null : scope === 'light' ? makeDark(lightAfter) : darkNow),
    [dual, scope, lightAfter, darkNow] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const lightResults = useMemo(() => evaluatePairs([...lightAfter], pairs), [lightAfter, pairs]);
  const darkResults = useMemo(() => (darkAfter ? evaluatePairs([...darkAfter], pairs) : []), [darkAfter, pairs]);
  const otherResults = useMemo(() => (darkOther ? evaluatePairs([...darkOther], pairs) : []), [darkOther, pairs]);
  const moodLooks = useMemo(
    () =>
      made
        ? (Object.fromEntries(PALETTE_MOODS.map((m) => [m, apply(tokens, paletteChanges(tokens, made[m].values))])) as Record<
            PaletteMood,
            TokenDef[]
          >)
        : null,
    [made, tokens]
  );
  const names = (id: string) => SHOWN.find(([r]) => r === id)?.[1] ?? tokens.find((t) => t.id === id)?.label ?? id;

  const label = (
    // The fold it sits in shows these words; the group keeps them as its name.
    <div className="sr-only" id={`${uid}-label`}>
      Palette from brand
    </div>
  );
  const brandRow = (
    <div className="ss-harmony-source">
      <span className="ss-chip lg" style={{ background: seed ?? undefined }} aria-hidden="true" />
      <span className="ss-harmony-source-text">
        <span className="ss-harmony-source-name">{dual ? 'Light brand' : 'Brand'}</span>
        <span className="ss-harmony-hex">{seed ?? 'not a plain color'}</span>
      </span>
      <button type="button" className="link-btn" onClick={onBrand}>
        Change<span className="sr-only"> brand color</span>
      </button>
    </div>
  );
  if (!dual && !palette) {
    return (
      <div className="ss-group ss-harmony" role="group" aria-labelledby={`${uid}-label`} ref={group}>
        {label}
        {brandRow}
        <p className="ss-palette-note">Give Brand a color of its own to make a palette from it.</p>
      </div>
    );
  }

  const name = palette ? PALETTE_MOOD_INFO[mood].label : '';
  const lower = name.toLowerCase();
  // Failing pairs, and pairs a palette colour is part of that cannot be measured: either keeps the light palette from
  // use. A dark palette the step makes is held the same way when a pair there fails; the dark palette as it is now is
  // never the step's to hold (a light-only step leaves it, problems and all).
  const lightHeld = lightMoves && palette!.unreadable.length > 0;
  const darkHeld = darkMoves && darkResults.some(isFailing);
  const held = lightHeld || darkHeld;
  const inUse = (!lightMoves || !changes.length) && (!darkMoves || !ownDark.length) && (lightMoves || darkMoves);
  const ops: EditOperation[] = [
    ...changes.map(([tokenId, value]): EditOperation => ({ type: 'token.set', tokenId, value })),
    ...pins.map(([tokenId, value]): EditOperation => ({ type: 'token.set', tokenId, value, scheme: 'dark' })),
    ...(darkMoves ? [{ type: 'token.setColorScheme', mode, regenerate: true } as EditOperation] : [])
  ];
  const action = !dual
    ? `Use the ${lower} palette`
    : scope === 'light'
      ? `Use ${name} for light colors`
      : scope === 'both'
        ? `Use ${name} for light and dark`
        : 'Remake dark colors';
  const run = () => {
    if (held || inUse) return;
    void commitOps(
      ops,
      dual && scope === 'dark' ? 'Remake dark colors' : `Use the ${lower} palette from the brand`,
      undefined,
      revision
    ).then(
      (r) =>
        r?.ok &&
        toast(
          !dual
            ? `Your site now uses the ${lower} palette.`
            : scope === 'light'
              ? `Your light colors now use the ${lower} palette.`
              : scope === 'both'
                ? `Your light and dark colors now use the ${lower} palette.`
                : 'Dark colors remade from the light ones.',
          'info',
          undoAction(r)
        )
    );
  };
  // What the step replaces, said before it is taken; the captions say which drawing is new.
  // The existing dark colors that differ from a fresh remake and that the step changes: what an owner may want to keep.
  // A difference is not authorship (a light-only step leaves dark colors that no longer follow the light ones), so the
  // words say what is true of them, not who set them.
  const losing = darkMoves && darkNow && darkAfter ? ownDark.filter((id) => differing(darkNow, darkAfter).includes(id)) : [];
  const own = losing.length;
  const yours =
    own === 1 ? '1 dark color that doesn’t follow your light colors now' : `${own} dark colors that don’t follow your light colors now`;
  const impact = inUse
    ? !dual
      ? 'Your site uses this palette.'
      : scope === 'dark'
        ? 'Your dark colors are the ones made from your light colors.'
        : scope === 'both'
          ? 'Your light and dark colors use this palette.'
          : 'Your light colors use this palette.'
    : !dual
      ? 'Replaces your colors. You can undo this.'
      : scope === 'light'
        ? 'Replaces your light colors. Your dark colors stay as they are. You can undo this.'
        : `Replaces ${scope === 'both' ? 'both palettes' : 'your dark colors'}${own ? `, including ${yours}` : ''}. You can undo this.`;
  const lighter = palette?.adjusted && luminance(palette.brand) > luminance(palette.requested);
  const alt = dual && darkAfter && darkOther && differing(darkAfter, darkOther).length > 0;
  const darkWord = darkHeld ? 'New dark' : scope === 'light' ? 'Dark now' : 'New dark';
  const sizes: SpecimenSize = dual ? 'pair' : 'wide';
  return (
    <div className="ss-group ss-harmony" role="group" aria-labelledby={`${uid}-label`} ref={group} data-scope={dual ? scope : undefined}>
      {label}
      {brandRow}
      {palette?.adjusted && lightMoves && (
        <p className="ss-palette-note ss-harmony-adjusted">
          <span className="ss-chip" style={{ background: palette.requested }} aria-hidden="true" />
          <span className="ss-harmony-diff-to" aria-hidden="true">
            →
          </span>
          <span className="ss-chip" style={{ background: palette.brand }} aria-hidden="true" />
          <span>
            Brand becomes {lighter ? 'lighter' : 'darker'}, <span className="ss-harmony-hex">{palette.brand}</span>, so links stay readable.
          </span>
        </p>
      )}
      {dual && (
        <div className="ss-harmony-scope">
          <ChoiceField
            label="Replace"
            full
            ringed
            value={scope}
            options={[
              {
                value: 'light',
                label: 'Light colors',
                disabled: !made,
                title: made ? undefined : 'Needs a brand color to make a palette from'
              },
              { value: 'both', label: 'Both', disabled: !made, title: made ? undefined : 'Needs a brand color to make a palette from' },
              { value: 'dark', label: 'Dark colors' }
            ]}
            onChange={setScope}
            hint={made ? undefined : 'Light colors and Both need a brand color to make a palette from. Give Brand a color of its own.'}
          />
        </div>
      )}
      {lightMoves && made && moodLooks ? (
        <div className="ss-harmony-moods">
          <div className="field-label" id={`${uid}-mood`}>
            Mood
          </div>
          <Segmented
            radio
            cards
            labelledBy={`${uid}-mood`}
            value={mood}
            options={PALETTE_MOODS.map((m) => {
              const p = made[m];
              const info = PALETTE_MOOD_INFO[m];
              const words =
                p.page === 'dark'
                  ? `${info.label} on dark backgrounds: with this brand, the theme’s colors are readable only on dark ones.`
                  : info.description;
              return {
                value: m,
                label: info.label,
                icon: p.unreadable.length ? <TriangleAlert className="ss-harmony-held" aria-hidden="true" /> : undefined,
                detail: (
                  <span className="ss-harmony-mood" data-mood={m}>
                    <Specimen tokens={moodLooks[m]} look={look} size="card" />
                    <span className="sr-only">
                      {p.unreadable.length ? 'Can’t be used. ' : ''}
                      {words}
                    </span>
                  </span>
                )
              };
            })}
            onChange={setMood}
          />
          <p className="ss-palette-note" aria-hidden="true">
            {palette!.page === 'dark'
              ? `${name} on dark backgrounds: with this brand, the theme’s colors are readable only on dark ones.`
              : PALETTE_MOOD_INFO[mood].description}
          </p>
        </div>
      ) : (
        <p className="ss-palette-note">Made from your light colors as they are now.</p>
      )}
      <div className={`ss-harmony-pair${dual ? '' : ' single'}`}>
        <Example
          label={!dual ? 'Your site' : lightMoves ? 'New light' : 'Light now'}
          scheme="light"
          tokens={lightAfter}
          results={lightResults}
          look={look}
          size={sizes}
          verdictId={`${uid}-light`}
        />
        {dual && darkAfter && <Example label={darkWord} scheme="dark" tokens={darkAfter} results={darkResults} look={look} size={sizes} />}
      </div>
      {alt && (
        <div className="ss-harmony-alt">
          <div className="ss-harmony-alt-text">
            {scope === 'light' ? (
              <span className="ss-palette-note">
                {otherResults.some(isFailing)
                  ? 'Your dark colors stay as they are. A dark palette made to match this one would be hard to read, so Both can’t use this mood.'
                  : lightHeld
                    ? 'Your dark colors stay as they are.'
                    : 'Your dark colors stay as they are. Choose Both to use this matching dark palette instead.'}
              </span>
            ) : own ? (
              <>
                <span className="ss-harmony-alt-name">Dark colors that differ from a fresh remake</span>
                <Changes ids={losing} from={darkNow!} to={darkAfter!} label="Dark colors that differ from a fresh remake" names={names} />
              </>
            ) : (
              <span className="ss-palette-note">Your dark colors now, which this replaces.</span>
            )}
          </div>
          <figure className="ss-harmony-example">
            <figcaption>
              <Moon aria-hidden="true" />
              {scope === 'light' ? 'Matching dark' : 'Dark now'}
            </figcaption>
            <Specimen tokens={darkOther!} look={look} size="pair" />
            <Readability results={otherResults} />
          </figure>
        </div>
      )}
      {held && (
        <div className="ss-harmony-held-note" id={`${uid}-held`}>
          <TriangleAlert aria-hidden="true" />
          <span>
            {lightHeld
              ? palette!.unreadable.every((r) => r.status === 'unknown')
                ? `Can’t be used: ${palette!.unreadable.length === 1 ? 'this pair can’t' : 'these pairs can’t'} be checked, so the palette might make ${palette!.unreadable.length === 1 ? 'it' : 'them'} hard to read.`
                : `Can’t be used: no palette from this brand keeps ${palette!.unreadable.length === 1 ? 'this' : 'these'} readable in this theme.`
              : 'Can’t be used: the dark colors it makes would be hard to read here.'}
            {/* The pairs, under the palette each is in, when both palettes hold the step. */}
            {[
              ...(lightHeld ? [{ key: 'light', name: 'Light', list: palette!.unreadable }] : []),
              ...(darkHeld ? [{ key: 'dark', name: 'Dark', list: darkResults.filter(isFailing) }] : [])
            ].map((g, _, all) => (
              <span className="ss-harmony-pairs" key={g.key}>
                {all.length > 1 && <span className="ss-harmony-pairs-name">{g.name}</span>}
                {g.list.map((r) => (
                  <span key={r.pair.id}>
                    {r.pair.use}
                    {r.status === 'unknown' ? ' (can’t be checked)' : ''}
                  </span>
                ))}
              </span>
            ))}
          </span>
        </div>
      )}
      <div className="ss-harmony-apply">
        {!held && (
          <p className="ss-palette-note" id={`${uid}-impact`}>
            {impact}
          </p>
        )}
        {/* Held or in use, it stays focusable (aria-disabled), so focus is not lost on use and its reason is read with it. */}
        <button
          type="button"
          className="btn btn-sm"
          aria-disabled={held || inUse || undefined}
          aria-describedby={held ? `${uid}-held` : `${uid}-impact`}
          onClick={run}
        >
          {action}
        </button>
      </div>
      {/* The colour by colour list is for checking, after the decision: the examples, the verdicts and the button come first. */}
      <Disclosure className="ss-harmony-each" summary="Colors in this palette">
        {[
          ...(lightMoves ? [{ key: 'light', name: dual ? 'New light colors' : '', tokens: lightAfter as Palette }] : []),
          ...(darkMoves && darkAfter ? [{ key: 'dark', name: 'New dark colors', tokens: darkAfter as Palette }] : [])
        ].map((l) => (
          <div key={l.key}>
            {l.name && <div className="ss-harmony-list-name">{l.name}</div>}
            <ul className="ss-harmony-chips" aria-label={l.name || 'Proposed colors'}>
              {SHOWN.filter(([id]) => css(l.tokens, id)).map(([id, chip]) => (
                <Tooltip key={id} state={css(l.tokens, id)}>
                  <li data-role={id} data-value={css(l.tokens, id)}>
                    <span className="ss-chip" style={{ background: css(l.tokens, id) }} aria-hidden="true" />
                    {chip}
                    <span className="sr-only"> {css(l.tokens, id)}</span>
                  </li>
                </Tooltip>
              ))}
            </ul>
          </div>
        ))}
      </Disclosure>
    </div>
  );
}
