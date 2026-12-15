/**
 * The review of styles laid over the site (engine/style-preset.ts), told by what changes rather than as two designs:
 * a line saying what the change comes to and the site-wide choices it makes, what is left out and why, then each
 * color once with its main and dark values side by side, each font with the text styles that follow it (a text style's
 * other changes said property by property), and the other sizes. Every exact value stays a fold away. Saved styles
 * (PersonalStyles.tsx, #5312) and imported design tokens (TokenImport.tsx, #5371, #5914) both show it before they apply.
 */
import { useId, type ReactNode } from 'react';
import type { ElementDefault, TextStyleValue, TokenGroup, TokenValue } from '@shared/types';
import type { PresetChange, PresetColor, PresetPlan, PresetSetting } from '@engine/style-preset';
import { sameValue } from '@shared/same';
import { FONT_DISPLAY_CHOICES } from '@shared/fonts';
import { ELEMENT_DEFAULT_LABELS } from '@shared/element-defaults';
import { Disclosure } from '../components/ui';
import { describe as describeMotion } from './SiteMotion';
import { reusedNote } from './preset-reused';
import './PersonalStyles.css';

const PALETTES: Record<string, string> = {
  single: 'One palette',
  system: 'A dark palette that follows the device',
  toggle: 'A dark palette with a Light/Dark switch'
};

/** Something of the file the review is of that didn't come in, and why: a token, or only its value in one mode. */
export interface FileLeftOut {
  path: string;
  reason: string;
  /** The mode (or companion file) it belongs to: a Figma mode's name, or "Dark" for a DTCG dark file's color. */
  mode?: string;
  /** Set when the token came in and only its value in `mode` didn't: a color with no dark value. */
  missing?: boolean;
}

/** A style of each other group, as the headline counts them. */
const GROUP_NOUNS: Record<string, string> = {
  space: 'size',
  container: 'page width',
  radius: 'corner',
  shadow: 'shadow',
  border: 'border'
};

/** A style of each group the headline says is added, first named as new. */
const ADDED_NOUNS: Record<string, string> = {
  color: 'new color',
  font: 'new font',
  text: 'new text style',
  space: 'new size',
  container: 'new page width',
  radius: 'new corner',
  shadow: 'new shadow',
  border: 'new border'
};

/** What a group of styles is called as a section of the review. */
const GROUP_TITLES: Partial<Record<string, string>> = {
  space: 'Spacing',
  container: 'Page width',
  radius: 'Corners',
  shadow: 'Shadows',
  border: 'Borders'
};

const isText = (v: TokenValue | null): v is TextStyleValue => !!v && typeof v === 'object' && !('token' in v);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Words in a list, the last after "and". */
const listed = (words: string[]) => (words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);

/** A font stack's first family, as people name the font. */
const firstFamily = (stack: string) => stack.split(',')[0].replace(/["']/g, '').trim();

/** A style's value as plain text: a text style by its font stack and metrics, a link by the style it follows. */
function exactText(v: TokenValue | null): string | null {
  if (v === null) return null;
  if (typeof v === 'string') return v;
  if ('token' in v) return v.token;
  return [
    String(v.family ?? '') || 'Inherited font',
    v.size,
    `weight ${v.weight}`,
    `line height ${v.lineHeight}`,
    `letter spacing ${v.tracking}`,
    v.transform && `casing ${v.transform}`,
    v.features && `features ${v.features}`,
    v.variations && `axes ${v.variations}`
  ]
    .filter(Boolean)
    .join(', ');
}

/** A color as the review shows it: a swatch with an edge on any background, and its value. */
function Swatch({ v }: { v: TokenValue | null }) {
  const text = exactText(v);
  if (text === null) return <span className="ps-none">none</span>;
  return (
    <span className="ps-value">
      <span className="ps-swatch" style={{ background: text }} aria-hidden="true" />
      <span className="mono">{text}</span>
    </span>
  );
}

/** One value becoming another: `old → new`, the arrow read as "becomes". */
function Becomes({ before, after }: { before: ReactNode; after: ReactNode }) {
  return (
    <span className="ps-becomes">
      <span className="ps-was">{before}</span>
      <span className="ps-arrow" aria-hidden="true">
        →
      </span>
      <span className="sr-only"> becomes </span>
      {after}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Type: each font once, with the text styles that only follow it
// ---------------------------------------------------------------------------

/** The properties of a text style, in the order the review names them. */
const TEXT_PROPS: Array<{ key: keyof TextStyleValue; name: string }> = [
  { key: 'family', name: 'Font' },
  { key: 'size', name: 'Size' },
  { key: 'weight', name: 'Weight' },
  { key: 'lineHeight', name: 'Line height' },
  { key: 'tracking', name: 'Letter spacing' },
  { key: 'transform', name: 'Casing' },
  { key: 'features', name: 'Features' },
  { key: 'variations', name: 'Axes' }
];

interface FontRow {
  key: string;
  /** The font styles making this change: none for text styles whose font changes with no font style changing. */
  changes: PresetChange[];
  before: string;
  after: string;
  /** The text styles whose only change is following this font. */
  follows: string[];
}
/** A property of a text style that changes. */
interface PropChange {
  name: string;
  before: string;
  after: string;
}
interface TextRow {
  change: PresetChange;
  props: PropChange[];
}

/** What changes of a text style, property by property; or as one value when either side is no text style's metrics. */
function textProps(b: TokenValue | null, a: TokenValue | null): PropChange[] {
  if (!isText(b) || !isText(a)) return [{ name: 'Value', before: exactText(b) ?? 'none', after: exactText(a) ?? 'none' }];
  return TEXT_PROPS.filter((p) => !sameValue(b[p.key] ?? null, a[p.key] ?? null)).map((p) => ({
    name: p.name,
    before: String(b[p.key] ?? 'none'),
    after: String(a[p.key] ?? 'none')
  }));
}

function typeModel(changes: PresetChange[]) {
  const fonts: FontRow[] = changes
    .filter((c) => c.group === 'font' && c.scheme === 'light')
    .map((c): FontRow => ({
      key: c.id,
      changes: [c],
      before: String(exactText(c.before) ?? ''),
      after: String(exactText(c.after) ?? ''),
      follows: []
    }));
  const texts: TextRow[] = [];
  for (const c of changes) {
    if (c.group !== 'text' || c.scheme !== 'light') continue;
    const props = textProps(c.before, c.after);
    if (props.length === 1 && props[0].name === 'Font') {
      const [before, after] = [props[0].before, props[0].after];
      let font = fonts.find((f) => f.before === before && f.after === after);
      if (!font) {
        font = { key: `text:${before}:${after}`, changes: [], before, after, follows: [] };
        fonts.push(font);
      }
      font.follows.push(c.label);
      continue;
    }
    texts.push({ change: c, props });
  }
  // Font styles that make the same change are one row, so the text styles that follow them aren't credited to one.
  const merged: FontRow[] = [];
  for (const f of fonts) {
    const same = merged.find((m) => m.before === f.before && m.after === f.after && m.changes.length && f.changes.length);
    if (same) {
      same.changes.push(...f.changes);
      same.follows.push(...f.follows);
    } else merged.push(f);
  }
  return { fonts: merged, texts };
}

/** A font change by the names people know a font by, or by its whole stack when only the fallbacks change. */
function FontChange({ before, after }: { before: string; after: string }) {
  const same = firstFamily(before) === firstFamily(after);
  return (
    <Becomes
      before={<span className={same ? 'mono' : 'ps-font'}>{same ? before : firstFamily(before) || 'Inherited font'}</span>}
      after={<span className={same ? 'mono' : 'ps-font'}>{same ? after : firstFamily(after) || 'Inherited font'}</span>}
    />
  );
}

/** A text style's changes, each property on its own line. */
function PropChanges({ props }: { props: PropChange[] }) {
  return props.map((p) => (
    <span key={p.name} className="ps-prop">
      <span className="ps-prop-name">{p.name}</span>
      {p.name === 'Font' ? (
        <FontChange before={p.before} after={p.after} />
      ) : (
        <Becomes before={<span className="mono">{p.before}</span>} after={<span className="mono">{p.after}</span>} />
      )}
    </span>
  ));
}

/** A style's value becoming another, as the review shows its kind; or the one value, when it stays or had none. */
export function ValueChange({ group, before, after }: { group: TokenGroup; before: TokenValue | null; after: TokenValue | null }) {
  const one = before === null || sameValue(before, after);
  const plain = (v: TokenValue | null) => (group === 'color' ? <Swatch v={v} /> : <span className="mono">{exactText(v) ?? 'none'}</span>);
  if (one) return plain(after);
  if (group === 'text') return <PropChanges props={textProps(before, after)} />;
  if (group === 'font') return <FontChange before={exactText(before) ?? ''} after={exactText(after) ?? ''} />;
  return <Becomes before={plain(before)} after={plain(after)} />;
}

// ---------------------------------------------------------------------------
// Site-wide choices
// ---------------------------------------------------------------------------

/** An element's default as the review says it: what it sets, a link by the style it follows, as the rest of the review names links. */
function elementText(d: ElementDefault | undefined): string {
  const parts = [
    d?.textStyle && `text style ${d.textStyle.token}`,
    d?.color && `color ${d.color.token}`,
    d?.underline && (d.underline === 'hover' ? 'underlined on hover' : 'always underlined'),
    d?.focus && 'strong focus ring'
  ].filter((x): x is string => !!x);
  return parts.length ? parts.join(', ') : 'The theme’s';
}

function settingRow(s: PresetSetting) {
  if (s.kind === 'colorScheme')
    return {
      key: 'scheme',
      name: 'Palettes',
      before: PALETTES[s.before ?? 'single'],
      after: PALETTES[s.after ?? 'single']
    };
  if (s.kind === 'motion')
    return {
      key: 'motion',
      name: 'Motion',
      before: s.before ? describeMotion(s.before) : 'The theme’s',
      after: s.after ? describeMotion(s.after) : 'The theme’s'
    };
  if (s.kind === 'elementDefault')
    return { key: `element:${s.tag}`, name: ELEMENT_DEFAULT_LABELS[s.tag], before: elementText(s.before), after: elementText(s.after) };
  return {
    key: `font:${s.family}`,
    name: `${s.family} loading`,
    before: FONT_DISPLAY_CHOICES[s.before as keyof typeof FONT_DISPLAY_CHOICES]?.label ?? s.before,
    after: FONT_DISPLAY_CHOICES[s.after as keyof typeof FONT_DISPLAY_CHOICES]?.label ?? s.after
  };
}

// ---------------------------------------------------------------------------
// The headline
// ---------------------------------------------------------------------------

/** Clauses as a sentence: `a, b, and c`. */
const clauses = (parts: string[]) => (parts.length < 3 ? parts.join(', and ') : `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}`);

/** What a change of palettes comes to, as part of the headline. */
function paletteClause(s: Extract<PresetSetting, { kind: 'colorScheme' }>): string {
  const [before, after] = [s.before ?? 'single', s.after ?? 'single'];
  if (before === 'single')
    return after === 'toggle'
      ? 'the site gains a dark palette with a Light/Dark switch'
      : 'the site gains a dark palette that follows the device';
  if (after === 'single') return 'the site goes back to one palette';
  return after === 'toggle' ? 'the dark palette gets a Light/Dark switch' : 'the dark palette now follows the device';
}

/** A color whose dark value changes: an existing dark value that becomes another. */
const darkChanges = (c: PresetColor) => !!c.dark && c.dark.before !== null && !sameValue(c.dark.before, c.dark.after);
const mainChanges = (c: PresetColor) => !c.added && c.main.before !== null && !sameValue(c.main.before, c.main.after);

/**
 * What laying the styles over the site comes to, in a sentence: said at the top of the review, and announced. A dark
 * palette new to the site is said as that, not as each of its colors changing.
 */
export function planHeadline(plan: PresetPlan): string {
  if (!plan.changed)
    return plan.skipped.length
      ? 'Nothing to apply: this site already has the styles it can take, and the rest are left out.'
      : 'Nothing to apply: this site already has these styles.';
  const { fonts, texts } = typeModel(plan.changes);
  const main = plan.colors.filter(mainChanges).length;
  const dark = plan.colors.filter((c) => !c.added && darkChanges(c)).length;
  const fontStyles = fonts.reduce((n, f) => n + f.changes.length, 0);
  const textStyles = texts.length + fonts.filter((f) => !f.changes.length).reduce((n, f) => n + f.follows.length, 0);
  const others = (group: string) => plan.changes.filter((c) => c.group === group).length;
  const kinds = [
    main && plural(main, 'color'),
    dark && plural(dark, 'dark color'),
    fontStyles && plural(fontStyles, 'font'),
    textStyles && plural(textStyles, 'text style'),
    ...Object.entries(GROUP_NOUNS).map(([group, noun]) => others(group) && plural(others(group), noun))
  ].filter((x): x is string => !!x);
  const one = kinds.length === 1 && /^1 /.test(kinds[0]);
  const scheme = plan.settings.find((s) => s.kind === 'colorScheme');
  const rest = plan.settings.length - (scheme ? 1 : 0);
  const addedOf = (group: string) => plan.added.filter((a) => a.group === group).length;
  const newKinds = Object.entries(ADDED_NOUNS)
    .map(([group, noun]) => addedOf(group) && plural(addedOf(group), noun))
    .filter((x): x is string => !!x);
  const parts = [
    kinds.length ? `${listed(kinds)} change${one ? 's' : ''}` : '',
    newKinds.length ? `${listed(newKinds)} ${plan.added.length === 1 ? 'is' : 'are'} added` : '',
    scheme ? paletteClause(scheme) : '',
    rest ? `${plural(rest, scheme ? 'other site-wide choice' : 'site-wide choice')} ${rest === 1 ? 'changes' : 'change'}` : ''
  ].filter(Boolean);
  const text = clauses(parts);
  return text ? `${text[0].toUpperCase()}${text.slice(1)}.` : 'Nothing here changes what the site looks like.';
}

// ---------------------------------------------------------------------------
// Left out
// ---------------------------------------------------------------------------

/** What didn't come in, as a sentence for the review's announcement: empty when everything did. */
export function leftOutSentence(leftOut: FileLeftOut[], skipped: PresetPlan['skipped'] = []): string {
  const count = leftOut.filter((l) => !l.missing).length + skipped.filter((s) => s.scheme !== 'dark').length;
  const partial = leftOut.filter((l) => l.missing).length + skipped.filter((s) => s.scheme === 'dark').length;
  const parts = [count && `${count} left out`, partial && `${plural(partial, 'color')} without a dark value`].filter(Boolean);
  return parts.length ? `${parts.join(', and ')}.` : '';
}

/**
 * Everything that didn't come in, with why, in one fold that is open when it is short: what of the file never came in,
 * what came in without one mode's value (counted apart, so the counts add up), and what the site refused. Shown in the
 * review, and on its own when nothing of the file can come in.
 */
export function LeftOut({
  leftOut,
  skipped = [],
  pathOf,
  testId,
  open
}: {
  leftOut: FileLeftOut[];
  skipped?: PresetPlan['skipped'];
  pathOf?: (id: string) => string | undefined;
  testId: string;
  /** Open whatever its length (when it is all there is to show). */
  open?: boolean;
}) {
  const whole = leftOut.filter((l) => !l.missing);
  const refused = skipped.filter((s) => s.scheme !== 'dark');
  const partialCount = leftOut.filter((l) => l.missing).length + skipped.filter((s) => s.scheme === 'dark').length;
  const partial = leftOut.filter((l) => l.missing);
  const count = whole.length + refused.length;
  if (!count && !partialCount) return null;
  const missingWords = partialCount ? `${plural(partialCount, 'color')} without a dark value` : '';
  const words = [
    whole.length && refused.length ? `${whole.length} from the file and ${refused.length} this site can’t take` : '',
    count && missingWords ? `plus ${missingWords}` : ''
  ].filter(Boolean);
  return (
    <Disclosure
      className="ps-left"
      open={open || count + partialCount <= 3 ? true : undefined}
      summary={
        count ? (
          <span className="ps-left-summary">
            Left out <span className="badge amber">{count}</span>
            {words.length > 0 && <span className="ps-why">{words.join(', ')}</span>}
          </span>
        ) : (
          <span className="ps-left-summary">
            Missing dark values <span className="badge amber">{partialCount}</span>
          </span>
        )
      }
      testId={`${testId}-left-out`}
    >
      <ul className="ps-list ps-left-list">
        {[...partial, ...whole].map((l, i) => (
          <li
            key={`file:${l.path}:${l.mode ?? ''}:${i}`}
            className="ps-row ps-skipped"
            data-left-out={l.mode ? `${l.path} (${l.mode})` : l.path}
          >
            <span className="ps-name mono">{l.path}</span>
            <span className="ps-why">
              {l.missing ? <span className="badge amber">No dark value</span> : l.mode && <span className="badge">{l.mode}</span>}{' '}
              {l.missing && l.mode && !l.reason.includes(l.mode) ? `${l.mode}: ${l.reason}` : l.reason}
            </span>
          </li>
        ))}
        {skipped.map((s) => (
          <li key={`${s.scheme ?? 'light'}:${s.id}`} className="ps-row ps-skipped" data-preset-skipped={s.id}>
            <span className="ps-name">
              {s.label}
              {pathOf?.(s.id) && <span className="ps-why mono">{pathOf(s.id)}</span>}
            </span>
            <span className="ps-why">
              {s.scheme === 'dark' && <span className="badge">Dark</span>} {s.reason}
            </span>
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

// ---------------------------------------------------------------------------
// The review
// ---------------------------------------------------------------------------

/** The most colors named in the summary's missing-dark line; past it the line counts and points at the table. */
const NAMED = 3;
const USES: Record<string, [string, string]> = {
  main: ['uses its main color in the dark palette', 'use their main colors in the dark palette'],
  kept: ['keeps the dark color the site has', 'keep the dark colors the site has'],
  made: ['gets a dark color the site makes from its main one', 'get dark colors the site makes from their main ones']
};

/** What the colors with no dark value come to, said from the values the review shows rather than assumed. */
function missingSentence(missing: Array<{ name: string; uses: string | null }>, hasDark: boolean): ReactNode {
  if (!hasDark) return 'The site has one palette, so it needs none.';
  const kinds = new Set(missing.map((m) => m.uses));
  if (missing.length > NAMED || kinds.size > 1 || kinds.has(null)) return 'The table shows what each one uses in the dark palette.';
  const [one, many] = USES[missing[0].uses!];
  return (
    <>
      {missing.map((m, i) => (
        <span key={m.name}>
          {i === 0 ? '' : i === missing.length - 1 ? ' and ' : ', '}
          <strong>{m.name}</strong>
        </span>
      ))}{' '}
      {missing.length === 1 ? one : many}.
    </>
  );
}

/**
 * What laying styles over the site does (engine/style-preset.ts), as a review tells it. Saved styles and imported
 * design tokens (TokenImport.tsx) both show it. `children` come first, `footnote` last. `missingDark` names the colors
 * (by the saved style's ID for them) whose source has no dark value, with why; `leftOut` is what of the source file
 * didn't come in; `palettes` says where each palette's values come from (a Figma mode's name); `decisions` is what the
 * author is asked before the changes are listed (TokenImportMatches.tsx, #5915).
 */
export function PlanReview({
  plan,
  testId,
  pathOf,
  source,
  missingDark,
  leftOut = [],
  palettes,
  decisions,
  footnote,
  children
}: {
  plan: PresetPlan;
  testId: string;
  /** What the styles come from, as the review names it beside a style the site calls something else: "the file". */
  source: string;
  /** Where a style came from, said beside it when it is left out: a tokens file's path for it. */
  pathOf?: (id: string) => string | undefined;
  missingDark?: ReadonlyMap<string, string>;
  leftOut?: FileLeftOut[];
  palettes?: { main?: string; dark?: string };
  decisions?: ReactNode;
  footnote?: ReactNode;
  children?: ReactNode;
}) {
  const uid = useId();
  const { fonts, texts } = typeModel(plan.changes);
  const hasDark = plan.darkPalette;
  const newPalette = plan.settings.some((s) => s.kind === 'colorScheme' && (s.before ?? 'single') === 'single');
  // The colors with no dark value, and what each uses in the dark palette, from the values the review shows.
  const missing = [...(missingDark?.keys() ?? [])].map((id) => {
    const c = plan.colors.find((x) => (x.from ?? x.id) === id);
    const d = c?.dark;
    const uses = !d
      ? null
      : sameValue(d.after, c.main.after)
        ? 'main'
        : d.before !== null && sameValue(d.before, d.after)
          ? 'kept'
          : 'made';
    return { name: c?.label ?? pathOf?.(id) ?? id, uses };
  });
  // What changes first: colors whose main value changes, then those whose dark value alone does, then new ones.
  const rank = (c: PresetColor) => (mainChanges(c) ? 0 : c.added ? 2 : 1);
  const colors = [...plan.colors].sort((a, b) => rank(a) - rank(b));
  const others = plan.changes.filter((c) => !['color', 'font', 'text'].includes(c.group));
  const addedType = plan.added.filter((a) => a.group === 'font' || a.group === 'text');
  const addedOther = plan.added.filter((a) => !['color', 'font', 'text'].includes(a.group));
  const otherGroups = [...new Set([...others.map((c) => c.group), ...addedOther.map((a) => a.group)])];
  const settings = plan.settings.filter((x) => x.kind !== 'colorScheme');

  /** A value the change leaves as it is, or makes for itself: muted, and said in words so it isn't color alone. */
  const kept = (v: TokenValue | null, words: string) => (
    <span className="ps-kept">
      <Swatch v={v} />
      <span className="ps-note-word">{words}</span>
    </span>
  );
  const colorCell = (c: PresetColor) => {
    const { before, after } = c.main;
    if (c.added || before === null) return <Swatch v={after} />;
    if (sameValue(before, after)) return kept(after, 'unchanged');
    return <Becomes before={<Swatch v={before} />} after={<Swatch v={after} />} />;
  };
  const darkCell = (c: PresetColor) => {
    const d = c.dark!;
    const why = missingDark?.get(c.from ?? c.id);
    // Whether the dark value changes comes from the values; where it comes from is said beside it.
    const value = darkChanges(c) ? <Becomes before={<Swatch v={d.before} />} after={<Swatch v={d.after} />} /> : null;
    if (why !== undefined)
      return (
        <span className="ps-missing">
          {value ?? (
            <span className="ps-kept">
              <Swatch v={d.after} />
            </span>
          )}
          <span className="badge amber">No dark value</span>
          <span className="sr-only">. {why}</span>
        </span>
      );
    if (value) return value;
    if (d.given) return <Swatch v={d.after} />;
    return kept(d.after, newPalette || d.before === null ? 'from main' : 'unchanged');
  };

  return (
    <div className="ps-review" data-testid={testId}>
      {children}
      <div className="ps-summary">
        <p className="ps-lede" data-preset-headline>
          {planHeadline(plan)}
        </p>
        {settings.length > 0 && (
          <ul className="ps-list ps-settings" aria-label="Site-wide choices">
            {settings.map(settingRow).map((r) => (
              <li key={r.key} className="ps-row" data-preset-setting={r.key}>
                <span className="ps-name">{r.name}</span>
                <span className="ps-values">
                  <Becomes before={<span className="ps-was">{r.before}</span>} after={<strong>{r.after}</strong>} />
                </span>
              </li>
            ))}
          </ul>
        )}
        {missing.length > 0 && (
          <p className="ps-attention" data-preset-missing-dark>
            <span className="badge amber">{plural(missing.length, 'color')} without a dark value</span>
            <span>{missingSentence(missing, hasDark)}</span>
          </p>
        )}
      </div>

      <LeftOut leftOut={leftOut} skipped={plan.skipped} pathOf={pathOf} testId={testId} />

      {decisions}

      {plan.colors.length > 0 && (
        <section aria-labelledby={`${uid}-colors`}>
          <h3 id={`${uid}-colors`}>Colors</h3>
          <table className="ps-colors">
            <thead>
              <tr>
                <th scope="col">Style</th>
                <th scope="col">
                  Main palette
                  {palettes?.main && <span className="ps-from"> from {palettes.main}</span>}
                </th>
                {hasDark && (
                  <th scope="col">
                    {newPalette ? 'New dark palette' : 'Dark palette'}
                    {palettes?.dark && <span className="ps-from"> from {palettes.dark}</span>}
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {colors.map((c) => (
                <tr key={c.id} data-preset-color={c.id} {...(c.added ? { 'data-preset-added': c.id } : {})}>
                  <th scope="row">
                    <span className="ps-name">
                      {c.label}
                      {c.added && <span className="badge">New</span>}
                    </span>
                  </th>
                  <td {...(mainChanges(c) ? { 'data-preset-change': `light:${c.id}` } : {})}>{colorCell(c)}</td>
                  {hasDark && (
                    <td
                      {...(c.dark && ((c.dark.given && c.dark.before === null) || darkChanges(c))
                        ? { 'data-preset-change': `dark:${c.id}` }
                        : {})}
                    >
                      {c.dark ? darkCell(c) : null}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {(fonts.length > 0 || texts.length > 0 || addedType.length > 0) && (
        <section aria-labelledby={`${uid}-type`}>
          <h3 id={`${uid}-type`}>Type</h3>
          <ul className="ps-list">
            {fonts.map((f) => (
              <li key={f.key} className="ps-row">
                <span className="ps-name">
                  {f.changes.length
                    ? f.changes.map((c, i) => (
                        <span key={c.id} data-preset-change={`light:${c.id}`}>
                          {i === 0 ? c.label : i === f.changes.length - 1 ? ` and ${c.label}` : `, ${c.label}`}
                        </span>
                      ))
                    : 'Text style font'}
                </span>
                <span className="ps-stack">
                  <FontChange before={f.before} after={f.after} />
                  {f.follows.length > 0 && (
                    <span className="ps-why" data-preset-follows>
                      {f.changes.length ? 'Used by ' : 'In '}
                      {listed(f.follows)}; {f.follows.length === 1 ? 'its' : 'their'} size, weight and spacing stay the same.
                    </span>
                  )}
                </span>
              </li>
            ))}
            {texts.map(({ change, props }) => (
              <li key={change.id} className="ps-row" data-preset-change={`light:${change.id}`}>
                <span className="ps-name">{change.label}</span>
                <span className="ps-stack">
                  <PropChanges props={props} />
                </span>
              </li>
            ))}
            {addedType.map((a) => (
              <li key={a.id} className="ps-row" data-preset-added={a.id}>
                <span className="ps-name">
                  {a.label}
                  <span className="badge">New</span>
                </span>
                <span className="ps-values mono">{exactText(a.value) ?? 'none'}</span>
              </li>
            ))}
          </ul>
          {(fonts.length > 0 || texts.length > 0) && (
            <Disclosure className="ps-exact" summary="Exact values" testId={`${testId}-exact`}>
              <ul className="ps-list">
                {plan.changes
                  .filter((c) => (c.group === 'font' || c.group === 'text') && c.scheme === 'light')
                  .map((c) => (
                    <li key={c.id} className="ps-row ps-exact-row">
                      <span className="ps-name">{c.label}</span>
                      <span className="ps-stack mono">
                        <span className="ps-was">{exactText(c.before) ?? 'none'}</span>
                        <span>
                          <span aria-hidden="true">→ </span>
                          <span className="sr-only">becomes </span>
                          {exactText(c.after) ?? 'none'}
                        </span>
                      </span>
                    </li>
                  ))}
              </ul>
            </Disclosure>
          )}
        </section>
      )}

      {otherGroups.map((g) => (
        <section key={g} aria-labelledby={`${uid}-${g}`}>
          <h3 id={`${uid}-${g}`}>{GROUP_TITLES[g] ?? 'Other styles'}</h3>
          <ul className="ps-list">
            {others
              .filter((c) => c.group === g)
              .map((c) => (
                <li key={`${c.scheme}:${c.id}`} className="ps-row" data-preset-change={`${c.scheme}:${c.id}`}>
                  <span className="ps-name">
                    {c.label}
                    {c.scheme === 'dark' && <span className="badge">Dark</span>}
                  </span>
                  <span className="ps-values">
                    <Becomes
                      before={<span className="mono">{exactText(c.before) ?? 'none'}</span>}
                      after={<span className="mono">{exactText(c.after) ?? 'none'}</span>}
                    />
                  </span>
                </li>
              ))}
            {addedOther
              .filter((a) => a.group === g)
              .map((a) => (
                <li key={a.id} className="ps-row" data-preset-added={a.id}>
                  <span className="ps-name">
                    {a.label}
                    <span className="badge">New</span>
                  </span>
                  <span className="ps-values mono">{exactText(a.value) ?? 'none'}</span>
                </li>
              ))}
          </ul>
        </section>
      ))}

      {plan.added.some((a) => a.savedAs) && (
        <p className="ps-hint">
          {listed(plan.added.filter((a) => a.savedAs).map((a) => `“${a.label}”`))} come
          {plan.added.filter((a) => a.savedAs).length === 1 ? 's' : ''} in beside this site’s own style of the same name.
        </p>
      )}
      {plan.reused.length > 0 && <p className="ps-hint">{reusedNote(plan.reused, source)}</p>}
      {footnote}
    </div>
  );
}
