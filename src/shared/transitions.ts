/**
 * The `transition` style value as a list (#4601): one layer per property, each with its own duration, delay and easing,
 * and each able to be hidden without being lost. A preset (`colors`, `shadow` and the rest) is still a value of its
 * own, timed by Duration and Easing; a list times every layer itself. A hidden layer writes nothing; a list with
 * nothing showing writes `transition-property: none`, so a state or a size can turn off a transition from elsewhere.
 *
 * Times are kept as they were typed: 1.2s stays 1.2s and 1200ms stays 1200ms.
 */
import {
  EASING_KEYWORDS,
  canonicalEasing,
  describeEasing,
  easingCss,
  easingCurve,
  easingError,
  easingFallbackCss,
  easingSamples
} from './easing';
import type { TransitionLayer, TransitionValue } from './types';

/** The easings a layer can name by word, in the order the panel lists them: the named easings of shared/easing.ts. */
export const TRANSITION_EASINGS: ReadonlyArray<{ value: string; label: string }> = Object.keys(EASING_KEYWORDS).map((value) => ({
  value,
  label: describeEasing(value)
}));

/** What a preset animates, as a list of CSS properties. Each lists properties these style controls can change. */
export const PRESET_PROPERTIES: Record<string, string[]> = {
  none: [],
  colors: ['color', 'background-color', 'border-color', 'text-decoration-color', 'fill', 'stroke', 'background-size'],
  shadow: ['box-shadow'],
  transform: ['translate', 'scale', 'rotate', 'transform'],
  opacity: ['opacity'],
  filter: ['filter'],
  common: [
    'color',
    'background-color',
    'border-color',
    'text-decoration-color',
    'fill',
    'stroke',
    'background-size',
    'box-shadow',
    'opacity',
    'translate',
    'scale',
    'rotate',
    'transform',
    'filter'
  ]
};

/**
 * Names a layer can animate that stand for several CSS properties, as the presets do. Each is a name no CSS property
 * has, so a layer's property is always read one way.
 */
export const TRANSITION_GROUPS: Record<string, { label: string; properties: string[] }> = {
  colors: { label: 'Colors', properties: PRESET_PROPERTIES.colors },
  movement: { label: 'Shift, scale and rotate', properties: PRESET_PROPERTIES.transform },
  common: { label: 'Colors, shadow, movement, opacity and filter', properties: PRESET_PROPERTIES.common }
};

/** The headings the property picker lists the properties under, in order. */
export const TRANSITION_PROPERTY_GROUPS = [
  'Common',
  'Color',
  'Visual effects',
  'Movement',
  'Size and spacing',
  'Position',
  'Border and corners',
  'Text',
  'Background'
] as const;

/** The properties a layer can animate, each with its picker's heading and the words it is listed by. */
export const TRANSITION_PROPERTIES: ReadonlyArray<{ value: string; label: string; group: (typeof TRANSITION_PROPERTY_GROUPS)[number] }> = [
  { value: 'all', label: 'Everything', group: 'Common' },
  ...Object.entries(TRANSITION_GROUPS).map(([value, g]) => ({ value, label: g.label, group: 'Common' as const })),
  { value: 'color', label: 'Text color', group: 'Color' },
  { value: 'background-color', label: 'Background color', group: 'Color' },
  { value: 'border-color', label: 'Border color', group: 'Color' },
  { value: 'outline-color', label: 'Outline color', group: 'Color' },
  { value: 'text-decoration-color', label: 'Underline color', group: 'Color' },
  { value: 'fill', label: 'Fill', group: 'Color' },
  { value: 'stroke', label: 'Stroke', group: 'Color' },
  { value: 'opacity', label: 'Opacity', group: 'Visual effects' },
  { value: 'box-shadow', label: 'Shadow', group: 'Visual effects' },
  { value: 'filter', label: 'Filter', group: 'Visual effects' },
  { value: 'backdrop-filter', label: 'Backdrop blur', group: 'Visual effects' },
  { value: 'clip-path', label: 'Clip shape', group: 'Visual effects' },
  { value: 'text-shadow', label: 'Text shadow', group: 'Visual effects' },
  { value: 'translate', label: 'Shift', group: 'Movement' },
  { value: 'scale', label: 'Scale', group: 'Movement' },
  { value: 'rotate', label: 'Rotate', group: 'Movement' },
  { value: 'transform', label: 'Transform', group: 'Movement' },
  { value: 'transform-origin', label: 'Turn and scale from', group: 'Movement' },
  { value: 'width', label: 'Width', group: 'Size and spacing' },
  { value: 'height', label: 'Height', group: 'Size and spacing' },
  { value: 'max-width', label: 'Max width', group: 'Size and spacing' },
  { value: 'max-height', label: 'Max height', group: 'Size and spacing' },
  { value: 'padding', label: 'Padding', group: 'Size and spacing' },
  { value: 'margin', label: 'Margin', group: 'Size and spacing' },
  { value: 'gap', label: 'Gap', group: 'Size and spacing' },
  { value: 'row-gap', label: 'Row gap', group: 'Size and spacing' },
  { value: 'column-gap', label: 'Column gap', group: 'Size and spacing' },
  { value: 'inset', label: 'Inset', group: 'Position' },
  { value: 'top', label: 'Top', group: 'Position' },
  { value: 'right', label: 'Right', group: 'Position' },
  { value: 'bottom', label: 'Bottom', group: 'Position' },
  { value: 'left', label: 'Left', group: 'Position' },
  { value: 'border-width', label: 'Border width', group: 'Border and corners' },
  { value: 'border-radius', label: 'Corner radius', group: 'Border and corners' },
  { value: 'outline-width', label: 'Outline width', group: 'Border and corners' },
  { value: 'outline-offset', label: 'Outline offset', group: 'Border and corners' },
  { value: 'font-size', label: 'Font size', group: 'Text' },
  { value: 'font-weight', label: 'Font weight', group: 'Text' },
  { value: 'letter-spacing', label: 'Letter spacing', group: 'Text' },
  { value: 'line-height', label: 'Line height', group: 'Text' },
  { value: 'word-spacing', label: 'Word spacing', group: 'Text' },
  { value: 'text-decoration-thickness', label: 'Underline thickness', group: 'Text' },
  { value: 'text-underline-offset', label: 'Underline offset', group: 'Text' },
  { value: 'font-variation-settings', label: 'Font variations', group: 'Text' },
  { value: 'background-position', label: 'Background position', group: 'Background' },
  { value: 'background-size', label: 'Background size', group: 'Background' }
];

const PROPERTY_LABELS = new Map(TRANSITION_PROPERTIES.map((p) => [p.value, p.label]));

export const MAX_TRANSITION_LAYERS = 12;
/** The longest a duration or a delay can be, in milliseconds, whichever unit it is written in. */
export const MAX_TRANSITION_TIME_MS = 60_000;
/** Where a layer starts when it is added. */
export const DEFAULT_TRANSITION_DURATION = '200ms';

const TIME = /^(-?)(\d+(?:\.\d+)?|\.\d+)(ms|s)$/;

/** A CSS time in milliseconds, or null when the text is not one this list takes. */
export function transitionMs(text: unknown, signed = false): number | null {
  if (typeof text !== 'string') return null;
  const m = TIME.exec(text.trim());
  if (!m || (m[1] && !signed)) return null;
  const ms = Number(m[2]) * (m[3] === 's' ? 1000 : 1) * (m[1] ? -1 : 1);
  return Number.isFinite(ms) && Math.abs(ms) <= MAX_TRANSITION_TIME_MS ? ms : null;
}

/** A time as it is typed: a bare number is milliseconds; anything else is kept as written, in its own unit. */
export function readTransitionTime(text: string, signed: boolean): string | null {
  const t = text.trim().toLowerCase().replace(/\s+/g, '');
  const written = /^-?(\d+(\.\d+)?|\.\d+)$/.test(t) ? `${t}ms` : t;
  return transitionMs(written, signed) === null ? null : written;
}

/** Milliseconds written in the unit `like` is in, so a time in seconds stays in seconds when a slider moves it. */
export function timeInUnitOf(ms: number, like: string): string {
  return /\ds$/.test(like.trim()) ? `${Math.round(ms) / 1000}s` : `${Math.round(ms)}ms`;
}

/** The control points of an easing, for drawing it; null when it is not one a layer takes. */
export function easingPoints(easing: string | undefined): [number, number, number, number] | null {
  return easingCurve(easing ?? 'ease');
}

/** The samples of a spring easing, named or the author's own, for drawing it; null for any other. */
export function easingSampleList(easing: string | undefined): number[] | null {
  return easingSamples(easing ?? 'ease');
}

/** Whether a stored style value is shaped as a transition list. */
export function isTransitionValue(v: unknown): v is TransitionValue {
  return !!v && typeof v === 'object' && !Array.isArray(v) && Array.isArray((v as { transitions?: unknown }).transitions);
}

const LAYER_KEYS = ['property', 'duration', 'delay', 'easing', 'hidden'];

/** Why one layer is not a transition the builder writes, or null when it is. */
export function transitionLayerError(v: unknown): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'Each transition must be an object naming its "property" and "duration".';
  const layer = v as Record<string, unknown>;
  const extra = Object.keys(layer).find((k) => !LAYER_KEYS.includes(k));
  if (extra !== undefined) return `A transition holds ${LAYER_KEYS.join(', ')} only, not "${extra.slice(0, 40)}".`;
  if (typeof layer.property !== 'string' || !PROPERTY_LABELS.has(layer.property))
    return `A transition's "property" must be one of: ${TRANSITION_PROPERTIES.map((p) => p.value).join(', ')}.`;
  const name = PROPERTY_LABELS.get(layer.property)!;
  if (transitionMs(layer.duration) === null)
    return `${name} "duration" must be a time such as 200ms or 1.2s, at most ${MAX_TRANSITION_TIME_MS / 1000}s.`;
  if (layer.delay !== undefined && transitionMs(layer.delay, true) === null)
    return `${name} "delay" must be a time such as 100ms or 0.5s (negative starts it partway), at most ${MAX_TRANSITION_TIME_MS / 1000}s either way.`;
  const easingProblem = layer.easing === undefined ? null : easingError(layer.easing);
  // A spring's own problem (out of range, or still moving at the end) says what to change.
  if (easingProblem && typeof layer.easing === 'string' && /^\s*spring\s*\(/i.test(layer.easing))
    return `${name} "easing": ${easingProblem}`;
  if (easingProblem)
    return `${name} "easing" must be one of ${TRANSITION_EASINGS.map((e) => e.value).join(', ')}, a curve such as cubic-bezier(0.2, 0, 0, 1) with both x values from 0 to 1, or a spring(damping, frequency) such as spring(0.5, 12).`;
  if (layer.hidden !== undefined && typeof layer.hidden !== 'boolean') return `${name} "hidden" must be true or false.`;
  return null;
}

/** Why a value is not a transition list, or null when it is. Hidden layers are checked too: they can be shown again. */
export function transitionError(v: unknown): string | null {
  if (!isTransitionValue(v) || Object.keys(v).some((k) => k !== 'transitions'))
    return 'A transition list must be { "transitions": [...] }, such as { "transitions": [{ "property": "opacity", "duration": "200ms" }] }.';
  if (v.transitions.length > MAX_TRANSITION_LAYERS) return `A transition list holds at most ${MAX_TRANSITION_LAYERS} transitions.`;
  for (const layer of v.transitions) {
    const error = transitionLayerError(layer);
    if (error) return error;
  }
  return null;
}

/**
 * A transition list as stored: keys in one order, times trimmed but in the unit they were written in, a curve spaced
 * as CSS prints it, and `delay`, `easing` and `hidden` only when they say something. Assumes it passed
 * `transitionError`.
 */
export function canonicalTransition(v: TransitionValue): TransitionValue {
  return {
    transitions: v.transitions.map((l): TransitionLayer => {
      const delay = l.delay !== undefined && transitionMs(l.delay, true) !== 0 ? { delay: l.delay.trim() } : {};
      const e = l.easing === undefined ? null : canonicalEasing(l.easing);
      const easing = e === null || e === 'ease' ? {} : { easing: e };
      return { property: l.property, duration: l.duration.trim(), ...delay, ...easing, ...(l.hidden ? { hidden: true } : {}) };
    })
  };
}

/**
 * The CSS a list that passed `transitionError` writes: the four longhands as matching lists, so a list always times
 * every property it names itself, whatever other rules set. A group is written as each of its properties with the
 * layer's timing. Nothing showing turns transitions off.
 */
export function transitionCss(v: TransitionValue): string[] {
  const shown = canonicalTransition(v).transitions.filter((l) => !l.hidden);
  const entries = shown.flatMap((l) =>
    (Object.hasOwn(TRANSITION_GROUPS, l.property) ? TRANSITION_GROUPS[l.property].properties : [l.property]).map((property) => ({
      property,
      duration: l.duration,
      easing: easingCss(l.easing ?? 'ease') ?? 'ease',
      fallback: easingFallbackCss(l.easing ?? 'ease') ?? easingCss(l.easing ?? 'ease') ?? 'ease',
      delay: l.delay ?? '0s'
    }))
  );
  if (!entries.length) return ['transition-property: none'];
  const list = (k: 'property' | 'duration' | 'easing' | 'delay' | 'fallback') => entries.map((e) => e[k]).join(', ');
  // A spring is `linear()` samples, written after a cubic-bezier() list a browser without `linear()` keeps.
  const springs = entries.some((e) => e.fallback !== e.easing);
  return [
    `transition-property: ${list('property')}`,
    `transition-duration: ${list('duration')}`,
    ...(springs ? [`transition-timing-function: ${list('fallback')}`] : []),
    `transition-timing-function: ${list('easing')}`,
    `transition-delay: ${list('delay')}`
  ];
}

/** A property a layer animates, as the panel names it. */
export function transitionPropertyLabel(property: string): string {
  return PROPERTY_LABELS.get(property) ?? property;
}

/** A list in words, for the panel: "Opacity 200ms, Shadow 1.2s after 100ms (hidden)". */
export function describeTransition(v: unknown): string {
  if (!isTransitionValue(v) || !v.transitions.length) return 'No transition';
  return v.transitions
    .map((l) =>
      transitionLayerError(l)
        ? 'Unreadable transition'
        : `${transitionPropertyLabel(l.property)} ${l.duration.trim()}${l.delay !== undefined && transitionMs(l.delay, true) !== 0 ? ` after ${l.delay.trim()}` : ''}${l.hidden ? ' (hidden)' : ''}`
    )
    .join(', ');
}

/**
 * The one layer a preset is, timed as it is timed where it is read: the group or property it animates, with that
 * duration (in milliseconds, as Duration holds it) and easing. Nothing for `none` or a value that is not a preset.
 */
export function presetTransitionLayers(preset: string, durationMs?: number, easing?: string): TransitionLayer[] {
  const property =
    preset === 'colors' || preset === 'common' ? preset : preset === 'transform' ? 'movement' : preset === 'shadow' ? 'box-shadow' : preset;
  if (preset === 'none' || !Object.hasOwn(PRESET_PROPERTIES, preset)) return [];
  const duration =
    typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0 ? `${durationMs}ms` : DEFAULT_TRANSITION_DURATION;
  const curve = easing !== undefined && easingPoints(easing) && easing !== 'ease' ? { easing } : {};
  return [{ property, duration, ...curve }];
}

/** A new layer, for the property given: timed as the panel's Duration starts. */
export function startingTransitionLayer(property: string): TransitionLayer {
  return { property, duration: DEFAULT_TRANSITION_DURATION };
}
