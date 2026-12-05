/**
 * Hover presets (#3492): named recipes of ordinary style rules for the motion portfolio sites use most. A preset is
 * nothing but the rules it writes: the Inspector and the assistant apply it in one edit (`node.setHoverPreset`), it
 * shows as on while every rule of its recipe is set to its value, and removing it clears only those of its rules that
 * still hold its values. Reduced motion is the generator's: a state's shift and scale apply only for visitors who have
 * not asked for less motion, and every transition finishes at once for those who have.
 */
import { canonicalStyleValue, styleScopeKey } from './styles';
import type { ResponsiveStyles, StyleScope, StyleState, StyleValue } from './types';

export const HOVER_PRESETS = ['lift-card', 'zoom-image', 'underline-link'] as const;
export type HoverPreset = (typeof HOVER_PRESETS)[number];
export const isHoverPreset = (v: unknown): v is HoverPreset => (HOVER_PRESETS as readonly unknown[]).includes(v);

/** Each preset as the Inspector names it. */
export const HOVER_PRESET_LABELS: Record<HoverPreset, string> = { 'lift-card': 'Lift card', 'zoom-image': 'Zoom image', 'underline-link': 'Underline link' };

/** What each preset does, for the Inspector's hint and the assistant's instructions. */
export const HOVER_PRESET_WORDS: Record<HoverPreset, string> = {
  'lift-card': 'the card rises 4px with a softer, larger shadow on hover and keyboard focus',
  'zoom-image': 'the picture grows slightly (scale 1.04) on hover, inside the frame around it that clips it',
  'underline-link': 'a text link\'s underline draws in across it on hover and keyboard focus'
};

/** One rule a preset writes: a property at rest, or in a state. */
export interface PresetRule {
  state?: StyleState;
  property: string;
  value: StyleValue;
}

/** The epic's motion timing: short, eased out, never a bounce. */
const TIMING = (ms: number): PresetRule[] => [
  { property: 'transitionDuration', value: ms },
  { property: 'transitionEasing', value: 'smooth' }
];

/**
 * The rules each preset writes, at whichever size it is applied for. The resting rules say what eases; the state rules
 * are what changes. A card rises on hover and on keyboard focus alike; a picture, which takes no focus of its own,
 * zooms under the pointer.
 */
const RECIPES: Record<HoverPreset, PresetRule[]> = {
  'lift-card': [
    { property: 'transition', value: 'common' },
    ...TIMING(200),
    ...(['hover', 'focus'] as const).flatMap((state): PresetRule[] => [
      { state, property: 'translateY', value: '-4px' },
      { state, property: 'shadow', value: { token: 'shadow.md' } }
    ])
  ],
  'zoom-image': [{ property: 'transition', value: 'transform' }, ...TIMING(300), { state: 'hover', property: 'scale', value: 1.04 }],
  'underline-link': [
    { property: 'underlineReveal', value: 'hidden' },
    { property: 'transition', value: 'colors' },
    ...TIMING(200),
    ...(['hover', 'focus'] as const).map((state): PresetRule => ({ state, property: 'underlineReveal', value: 'shown' }))
  ]
};

export const hoverPresetRules = (preset: HoverPreset): readonly PresetRule[] => RECIPES[preset];

/** The style properties a preset writes, each once. */
export const hoverPresetProps = (preset: HoverPreset): string[] => [...new Set(RECIPES[preset].map((r) => r.property))];

const same = (a: StyleValue | undefined, b: StyleValue): boolean => a !== undefined && JSON.stringify(canonicalStyleValue(a)) === JSON.stringify(canonicalStyleValue(b));

/** Whether one rule of a preset holds its value in `styles`, at `scope`. */
export function presetRuleHolds(styles: ResponsiveStyles | undefined, scope: StyleScope, rule: PresetRule): boolean {
  const bucket = styles?.[styleScopeKey(scope, rule.state)];
  return !!bucket && typeof bucket === 'object' && Object.hasOwn(bucket, rule.property) && same(bucket[rule.property], rule.value);
}

/**
 * How much of a preset `styles` hold at `scope`: all of its rules (it is on), some (it was changed since, or partly
 * removed: Remove still clears what is left of it), or none.
 */
export function hoverPresetMatch(styles: ResponsiveStyles | undefined, preset: HoverPreset, scope: StyleScope = 'base'): 'all' | 'some' | 'none' {
  const held = RECIPES[preset].filter((r) => presetRuleHolds(styles, scope, r)).length;
  return held === RECIPES[preset].length ? 'all' : held ? 'some' : 'none';
}

/** What a preset is applied to, as far as deciding whether it fits there. */
export interface PresetTarget {
  /** The kind of the element styled (a part's own node in its design); unknown for a part a component's code draws. */
  kind?: string;
  /** The style controls offered there; undefined offers every property. */
  controls?: readonly string[];
  /** A link's appearance. */
  appearance?: unknown;
  /** For a picture: whether the element around it clips what spills out of it. Unknown for a part its code draws. */
  framed?: boolean;
}

/** Appearances a drawn underline suits: a text link, or a button drawn as text. */
const UNDERLINED = new Set(['link', 'text']);

/**
 * Why a preset does not fit `target`, or null when it does. A part a component's code draws (no kind) fits by the
 * controls it offers: a card offers a shift and a shadow, a picture a scale and no shift, a text link a drawn underline.
 */
export function hoverPresetProblem(preset: HoverPreset, target: PresetTarget): string | null {
  const name = HOVER_PRESET_LABELS[preset];
  const missing = target.controls ? hoverPresetProps(preset).filter((p) => !target.controls!.includes(p)) : [];
  if (missing.length) return `${name} cannot be applied here: this element does not offer ${missing.join(', ')}.`;
  const { kind, controls } = target;
  switch (preset) {
    case 'lift-card':
      if (kind === undefined ? !controls?.includes('shadow') : kind !== 'element') return `${name} is for a card: a container (a box that holds content), or a component part that is one.`;
      return null;
    case 'zoom-image':
      if (kind === undefined ? !!controls?.includes('translateY') : kind !== 'image') return `${name} is for a picture: an image element, or a component's picture part.`;
      if (target.framed === false) return `${name} needs a frame that clips the picture, or it would spill over what is around it: set overflow "clip" (Overflow: Clip) on the element around it, for all sizes, first.`;
      return null;
    case 'underline-link':
      if (kind === undefined ? !controls?.includes('underlineReveal') : kind !== 'link') return `${name} is for a link shown as text.`;
      if (kind === 'link' && !UNDERLINED.has(String(target.appearance))) return `${name} is for a link shown as text: set its appearance to "link" or "text" first. A filled or outlined button keeps its own hover.`;
      return null;
  }
}

/** Overflow values that clip what spills out of a box. */
export const clipsOverflow = (styles: ResponsiveStyles | undefined): boolean => ['hidden', 'clip'].includes(String(styles?.base?.overflow ?? ''));

/** How the assistant's style tools take a preset, for their descriptions. */
export const HOVER_PRESET_TOOL_HELP = `hoverPreset applies a named hover effect in one step instead of single styles, at scope, with styles [] and no state: ${HOVER_PRESETS.map((p) => `"${p}" (${HOVER_PRESET_WORDS[p]})`).join(', ')}. {"preset": name, "on": false} removes those of its rules that still hold its values; other styles stay.`;

/** The style tools' hoverPreset parameter, as JSON Schema. */
export const HOVER_PRESET_PARAM = {
  type: 'object',
  properties: { preset: { type: 'string', enum: [...HOVER_PRESETS] }, on: { type: 'boolean', description: 'true applies it, false removes it.' } },
  required: ['preset', 'on'],
  additionalProperties: false
} as const;
