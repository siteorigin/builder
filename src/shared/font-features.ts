/**
 * OpenType features and variable font axes (#4527): what a font's files offer, the features the editor names in groups,
 * and the CSS values a text style or a text element keeps its choices in (`font-feature-settings` and
 * `font-variation-settings`, one canonical spelling each), read and written strictly so nothing but tags and numbers
 * ever reaches the generated CSS.
 */

/** A variable font's axis, as its `fvar` table declares it. */
export interface FontAxis {
  /** The four-letter tag: a registered one in lower case (`wdth`, `opsz`), a custom one in capitals (`GRAD`). */
  tag: string;
  min: number;
  max: number;
  default: number;
  /** What the font calls the axis, when its name table says. */
  name?: string;
  /** The font marks it hidden: one meant to be set through another axis or its instances, so it gets no slider. */
  hidden?: true;
}

/** What a font family's files offer: the feature tags their layout tables list, and their variable axes. */
export interface FontTypography {
  features: string[];
  axes: FontAxis[];
}

/** One file of a family, as the editor picks among them: its face, and what it offers (null when it could not be read). */
export interface FaceTypography {
  style: 'normal' | 'italic';
  /** A weight, or a variable font's range (`100 900`). */
  weight: string;
  unicodeRange?: string;
  typography: FontTypography | null;
}

/** A family's files, for the features picker and axis sliders: the project's own and the theme's, as the site loads them. */
export interface FamilyTypography {
  faces: FaceTypography[];
}

type FeatureGroup = 'Ligatures' | 'Numbers' | 'Capitals' | 'Alternates';

interface FeatureDef {
  tag: string;
  label: string;
  group: FeatureGroup;
  /** On unless turned off: common and contextual ligatures and contextual alternates. Their choice is to turn them off. */
  defaultOn?: true;
}

const ss = Array.from({ length: 20 }, (_, k): FeatureDef => {
  const n = String(k + 1).padStart(2, '0');
  return { tag: `ss${n}`, label: `Stylistic set ${k + 1}`, group: 'Alternates' };
});
const cv = Array.from({ length: 99 }, (_, k): FeatureDef => {
  const n = String(k + 1).padStart(2, '0');
  return { tag: `cv${n}`, label: `Character variant ${k + 1}`, group: 'Alternates' };
});

/** The features the editor offers, grouped as the picker shows them. A font's other features are left to the font. */
export const FEATURES: readonly FeatureDef[] = [
  { tag: 'liga', label: 'Common ligatures', group: 'Ligatures', defaultOn: true },
  { tag: 'clig', label: 'Contextual ligatures', group: 'Ligatures', defaultOn: true },
  { tag: 'dlig', label: 'Discretionary ligatures', group: 'Ligatures' },
  { tag: 'hlig', label: 'Historical ligatures', group: 'Ligatures' },
  { tag: 'lnum', label: 'Lining figures', group: 'Numbers' },
  { tag: 'onum', label: 'Oldstyle figures', group: 'Numbers' },
  { tag: 'tnum', label: 'Tabular figures', group: 'Numbers' },
  { tag: 'pnum', label: 'Proportional figures', group: 'Numbers' },
  { tag: 'zero', label: 'Slashed zero', group: 'Numbers' },
  { tag: 'frac', label: 'Fractions', group: 'Numbers' },
  { tag: 'sups', label: 'Superscript', group: 'Numbers' },
  { tag: 'subs', label: 'Subscript', group: 'Numbers' },
  { tag: 'ordn', label: 'Ordinals', group: 'Numbers' },
  { tag: 'smcp', label: 'Small capitals', group: 'Capitals' },
  { tag: 'c2sc', label: 'Capitals to small capitals', group: 'Capitals' },
  { tag: 'pcap', label: 'Petite capitals', group: 'Capitals' },
  { tag: 'c2pc', label: 'Capitals to petite capitals', group: 'Capitals' },
  { tag: 'case', label: 'Case-sensitive forms', group: 'Capitals' },
  { tag: 'titl', label: 'Titling capitals', group: 'Capitals' },
  { tag: 'calt', label: 'Contextual alternates', group: 'Alternates', defaultOn: true },
  { tag: 'salt', label: 'Stylistic alternates', group: 'Alternates' },
  { tag: 'swsh', label: 'Swashes', group: 'Alternates' },
  ...ss,
  ...cv
];

export const FEATURE_GROUPS: readonly FeatureGroup[] = ['Ligatures', 'Numbers', 'Capitals', 'Alternates'];

const FEATURE_BY_TAG = new Map(FEATURES.map((f) => [f.tag, f]));
export const featureDef = (tag: string): FeatureDef | undefined => FEATURE_BY_TAG.get(tag);

/** The registered axes' names, and `wght`, which the weight control already sets and the axis sliders leave to it. */
const AXIS_NAMES: Readonly<Record<string, string>> = {
  wght: 'Weight',
  wdth: 'Width',
  opsz: 'Optical size',
  slnt: 'Slant',
  ital: 'Italic',
  GRAD: 'Grade'
};
/** The axes the weight and style controls already set: the sliders leave them alone. */
export const AXES_SET_ELSEWHERE: ReadonlySet<string> = new Set(['wght']);

/** An axis's name: the registered one, then the font's own, then its tag. */
export const axisLabel = (axis: Pick<FontAxis, 'tag' | 'name'>) => AXIS_NAMES[axis.tag] ?? axis.name ?? axis.tag;

/** A four-character OpenType tag the CSS may carry: letters and digits only, so it can never escape its quotes. */
const TAG_RE = /^[A-Za-z0-9]{4}$/;
export const isTag = (tag: string) => TAG_RE.test(tag);

/** One `"tag" value` pair of a font-feature-settings or font-variation-settings value. */
const PAIR_RE = /^\s*(?:"([^"]*)"|'([^']*)')(?:\s+(on|off|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?))?\s*$/i;

/** The most a feature's value can be (an alternate's index) and the widest an axis's value can range. */
const MAX_FEATURE_VALUE = 999;
const MAX_AXIS_VALUE = 32767;

export type Settings = Record<string, number>;

/**
 * The tags and values of a `font-feature-settings` (`features`) or `font-variation-settings` (`variations`) value, or
 * null when it is not one this module wrote: `normal` and the empty string are no settings. A feature's value is a
 * whole number (`on` is 1 and `off` 0, a bare tag 1); an axis's is any number and must be given.
 */
export function parseSettings(value: string, kind: 'features' | 'variations'): Settings | null {
  const text = value.trim();
  if (!text || text === 'normal') return {};
  const out: Settings = {};
  for (const part of text.split(',')) {
    const m = PAIR_RE.exec(part);
    if (!m) return null;
    const tag = m[1] ?? m[2];
    if (!isTag(tag) || tag in out) return null;
    const raw = m[3]?.toLowerCase();
    let n: number;
    if (kind === 'features') {
      n = raw === undefined || raw === 'on' ? 1 : raw === 'off' ? 0 : Number(raw);
      if (!Number.isInteger(n) || n < 0 || n > MAX_FEATURE_VALUE) return null;
    } else {
      if (raw === undefined || raw === 'on' || raw === 'off') return null;
      n = Number(raw);
      if (!Number.isFinite(n) || Math.abs(n) > MAX_AXIS_VALUE) return null;
    }
    out[tag] = n;
  }
  return out;
}

/** A number as CSS writes it: at most three decimals, no trailing zeros. */
const num = (n: number) => String(Math.round(n * 1000) / 1000);

/** The CSS value for settings, tags in their own order: `normal` when there are none. */
export function formatSettings(settings: Settings): string {
  const pairs = Object.entries(settings).filter(([tag, n]) => isTag(tag) && Number.isFinite(n));
  return pairs.length ? pairs.map(([tag, n]) => `"${tag}" ${num(n)}`).join(', ') : 'normal';
}

/** A value in its one spelling (`"tnum" 1, "liga" 0`), or null when it is none. */
export function normalSettings(value: string, kind: 'features' | 'variations'): string | null {
  const s = parseSettings(value, kind);
  return s && formatSettings(s);
}

/**
 * The tags among the settings a font does not offer: features its layout tables do not list, axes it does not have.
 * Empty when the font is unknown (no files to read), since nothing can be said about it then.
 */
export function unsupportedTags(settings: Settings, kind: 'features' | 'variations', font: FontTypography | null | undefined): string[] {
  if (!font) return [];
  const have = new Set(kind === 'features' ? font.features : font.axes.map((a) => a.tag));
  return Object.keys(settings).filter((tag) => !have.has(tag));
}

/** A face's weight (`400`, or a variable range `100 900`) as its lowest and highest. */
function weightRange(face: string): [number, number] | null {
  const [a, b = a] = face.trim().split(/\s+/).map(Number);
  // A range written high to low is read low to high, as the browser reads it.
  return Number.isFinite(a) && Number.isFinite(b) ? [Math.min(a, b), Math.max(a, b)] : null;
}

/**
 * The faces the browser draws `weight` with, as CSS matches weights: those that cover it; else, for a weight from 400
 * to 500, the nearest heavier up to 500, then the nearest lighter, then the nearest heavier; for a lighter weight, the
 * nearest lighter then heavier; for a heavier one, the nearest heavier then lighter.
 */
function facesAtWeight<F extends { weight: string }>(faces: F[], weight: number): F[] {
  const ranged = faces.map((f) => ({ f, r: weightRange(f.weight) }));
  const known = ranged.filter((x): x is { f: F; r: [number, number] } => !!x.r);
  if (!known.length) return faces;
  const covering = known.filter(({ r }) => r[0] <= weight && weight <= r[1]);
  if (covering.length) return covering.map((x) => x.f);
  const heavier = known.filter(({ r }) => r[0] > weight);
  const lighter = known.filter(({ r }) => r[1] < weight);
  const nearest = (list: typeof known, edge: (r: [number, number]) => number) => {
    if (!list.length) return [];
    const best = Math.min(...list.map(({ r }) => Math.abs(edge(r) - weight)));
    return list.filter(({ r }) => Math.abs(edge(r) - weight) === best).map((x) => x.f);
  };
  const up = () => nearest(heavier, (r) => r[0]);
  const down = () => nearest(lighter, (r) => r[1]);
  const order =
    weight >= 400 && weight <= 500
      ? [
          () =>
            nearest(
              heavier.filter(({ r }) => r[0] <= 500),
              (r) => r[0]
            ),
          down,
          up
        ]
      : weight < 400
        ? [down, up]
        : [up, down];
  for (const pick of order) {
    const found = pick();
    if (found.length) return found;
  }
  return faces;
}

/**
 * What a family offers text set in `style` at `weight` (#4527): the files the browser would draw it with, as one. Those
 * are the faces in that style (all of them when it has none) at the weight, as CSS matches faces, each of them one
 * subset of the family's characters. A feature any of them lists is offered, since each subset lists what its
 * characters need; an axis is offered over the range every face that has it shares, so a value never lands outside one
 * of them, and not at all when they share none. Null when none of those files could be read: then nothing can be said
 * about the font.
 */
export function familyTypography(
  family: FamilyTypography | null | undefined,
  style: 'normal' | 'italic' = 'normal',
  weight = 400
): FontTypography | null {
  if (!family) return null;
  const inStyle = family.faces.filter((f) => f.style === style);
  const styled = inStyle.length ? inStyle : family.faces;
  const read = facesAtWeight(styled, weight).flatMap((f) => (f.typography ? [f.typography] : []));
  if (!read.length) return null;
  const features = new Set<string>();
  const axes = new Map<string, FontAxis | null>();
  for (const t of read) {
    for (const f of t.features) features.add(f);
    for (const a of t.axes) {
      if (!axes.has(a.tag)) {
        axes.set(a.tag, { ...a });
        continue;
      }
      const had = axes.get(a.tag);
      if (!had) continue;
      const min = Math.max(had.min, a.min);
      const max = Math.min(had.max, a.max);
      const hidden = had.hidden || a.hidden;
      axes.set(
        a.tag,
        min < max ? { ...had, min, max, default: Math.min(max, Math.max(min, had.default)), ...(hidden ? { hidden } : {}) } : null
      );
    }
  }
  return { features: [...features].sort(), axes: [...axes.values()].filter((a): a is FontAxis => !!a) };
}

/** Settings in words, for a reset's label and a change's summary: "tabular figures on, common ligatures off"; "none". */
export function describeSettings(value: unknown, kind: 'features' | 'variations'): string {
  const settings = typeof value === 'string' ? parseSettings(value, kind) : null;
  if (!settings || !Object.keys(settings).length) return 'none';
  return Object.entries(settings)
    .map(([tag, n]) =>
      kind === 'features'
        ? `${(featureDef(tag)?.label ?? `"${tag}"`).toLowerCase()} ${n === 0 ? 'off' : n === 1 ? 'on' : n}`
        : `${axisLabel({ tag }).toLowerCase()} ${Math.round(n * 100) / 100}`
    )
    .join(', ');
}
