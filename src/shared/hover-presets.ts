/**
 * Hover presets (#3492): named recipes of ordinary style rules for the motion portfolio sites use most. A preset is
 * nothing but the rules it writes: the Inspector and the assistant apply it in one edit (`node.setHoverPreset`), it
 * shows as on while every rule of its recipe is set to its value, and removing it clears only those of its rules that
 * still hold its values. Reduced motion is the generator's: a state's shift and scale apply only for visitors who have
 * not asked for less motion, and every transition finishes at once for those who have.
 */
import { canonicalStyleValue, partStyleControls } from './styles';
import { styleScopeKey, type ComponentDefinition, type ResponsiveStyles, type StyleScope, type StyleState, type StyleValue } from './types';

export const HOVER_PRESETS = ['lift-card', 'zoom-image', 'underline-link'] as const;
export type HoverPreset = (typeof HOVER_PRESETS)[number];
export const isHoverPreset = (v: unknown): v is HoverPreset => (HOVER_PRESETS as readonly unknown[]).includes(v);

/** Each preset as the Inspector names it. */
export const HOVER_PRESET_LABELS: Record<HoverPreset, string> = {
  'lift-card': 'Lift card',
  'zoom-image': 'Zoom image',
  'underline-link': 'Underline link'
};

/** What each preset does, for the Inspector's hint and the assistant's instructions. */
export const HOVER_PRESET_WORDS: Record<HoverPreset, string> = {
  'lift-card': 'a card rises 4px with a larger shadow on hover and focus',
  'zoom-image': 'a picture scales to 1.04 on hover inside its own edges (an image nothing around clips gets a clipping box of its own)',
  'underline-link': "a text link's underline draws in on hover and focus"
};

/** One rule a preset writes: a property at rest, or in a state. */
export interface PresetRule {
  state?: StyleState;
  property: string;
  value: StyleValue;
}

/**
 * What eases, in the epic's motion timing: short, eased out, never a bounce. A list (#4601), so it times every
 * property it names itself, with no delay, whatever a list at another size or a Duration elsewhere says.
 */
const EASES = (property: string, ms: number): PresetRule => ({
  property: 'transition',
  value: { transitions: [{ property, duration: `${ms}ms`, easing: 'smooth' }] }
});

/**
 * The rules each preset writes, at whichever size it is applied for. The resting rules say what eases; the state rules
 * are what changes. A card rises on hover and on keyboard focus alike; a picture, which takes no focus of its own,
 * zooms under the pointer.
 */
const RECIPES: Record<HoverPreset, PresetRule[]> = {
  'lift-card': [
    EASES('common', 200),
    ...(['hover', 'focus'] as const).flatMap((state): PresetRule[] => [
      { state, property: 'translateY', value: '-4px' },
      { state, property: 'shadow', value: { token: 'shadow.md' } }
    ])
  ],
  'zoom-image': [EASES('movement', 300), { state: 'hover', property: 'scale', value: 1.04 }],
  'underline-link': [
    { property: 'underlineReveal', value: 'hidden' },
    EASES('colors', 200),
    ...(['hover', 'focus'] as const).map((state): PresetRule => ({ state, property: 'underlineReveal', value: 'shown' }))
  ]
};

export const hoverPresetRules = (preset: HoverPreset): readonly PresetRule[] => RECIPES[preset];

/** The style properties a preset writes, each once. */
export const hoverPresetProps = (preset: HoverPreset): string[] => [...new Set(RECIPES[preset].map((r) => r.property))];

const same = (a: StyleValue | undefined, b: StyleValue): boolean =>
  a !== undefined && JSON.stringify(canonicalStyleValue(a)) === JSON.stringify(canonicalStyleValue(b));

/** Whether one rule of a preset holds its value in `styles`, at `scope`. */
export function presetRuleHolds(styles: ResponsiveStyles | undefined, scope: StyleScope, rule: PresetRule): boolean {
  const bucket = styles?.[styleScopeKey(scope, rule.state)];
  return !!bucket && typeof bucket === 'object' && Object.hasOwn(bucket, rule.property) && same(bucket[rule.property], rule.value);
}

/**
 * How much of a preset `styles` hold at `scope`: all of its rules (it is on), some (it was changed since, or partly
 * removed: Remove still clears what is left of it), or none.
 */
export function hoverPresetMatch(
  styles: ResponsiveStyles | undefined,
  preset: HoverPreset,
  scope: StyleScope = 'base'
): 'all' | 'some' | 'none' {
  const held = RECIPES[preset].filter((r) => presetRuleHolds(styles, scope, r));
  if (held.length === RECIPES[preset].length) return 'all';
  // What a preset leaves at rest is no trace of it: the presets share their timing, and authors set what eases by hand.
  // What it changes in a state is, and so is the hidden underline, which nothing else writes.
  return held.some((r) => r.state || r.property === 'underlineReveal') ? 'some' : 'none';
}

/**
 * The rules removing a preset clears at `scope`: those still at its values, while a trace of it is (see
 * hoverPresetMatch); nothing when only resting transitions it shares with other presets, or an author's own, are left.
 */
export function hoverPresetHeld(styles: ResponsiveStyles | undefined, preset: HoverPreset, scope: StyleScope = 'base'): PresetRule[] {
  return hoverPresetMatch(styles, preset, scope) === 'none' ? [] : RECIPES[preset].filter((r) => presetRuleHolds(styles, scope, r));
}

/** What a preset is applied to, as far as deciding whether it fits there. */
export interface PresetTarget {
  /** The kind of the element styled (a part's own node in its design); unknown for a part a component's code draws. */
  kind?: string;
  /** The style controls offered there; undefined offers every property. */
  controls?: readonly string[];
  /** A link's appearance. */
  appearance?: unknown;
  /** For a picture: whether the element around it clips what spills out of it at every size, or its own box does. */
  framed?: boolean;
  /** For an image element: Zoom image gives it a clipping box of its own when nothing around it clips (#4096). */
  framesItself?: boolean;
}

/** Appearances a drawn underline suits: a text link, or a button drawn as text. */
const UNDERLINED = new Set(['link', 'text']);

/**
 * Why a preset does not fit `target`, or null when it does. A part a component's code draws (no kind) fits by the
 * controls it offers: a card offers a shift and a shadow, a picture a scale and no shift, a text link a drawn underline.
 */
export function hoverPresetProblem(preset: HoverPreset, target: PresetTarget): string | null {
  const name = HOVER_PRESET_LABELS[preset];
  const { kind, controls } = target;
  const kindProblem = (): string | null => {
    switch (preset) {
      case 'lift-card':
        // A code part offering a drawn underline is a link or button, whatever else it offers (#4175).
        return (kind === undefined ? !controls?.includes('shadow') || controls.includes('underlineReveal') : kind !== 'element')
          ? `${name} is for a card: a container (a box that holds content), or a component part that is one.`
          : null;
      case 'zoom-image':
        return (kind === undefined ? !controls?.includes('scale') || controls.includes('translateY') : kind !== 'image')
          ? `${name} is for a picture: an image element, or a component's picture part.`
          : null;
      case 'underline-link':
        if (kind === undefined ? !controls?.includes('underlineReveal') : kind !== 'link') return `${name} is for a link shown as text.`;
        return kind === 'link' && !UNDERLINED.has(String(target.appearance))
          ? `${name} is for a link shown as text: set its appearance to "link" or "text" first. A filled or outlined button keeps its own hover.`
          : null;
    }
  };
  const wrongKind = kindProblem();
  if (wrongKind) return wrongKind;
  const missing = controls ? hoverPresetProps(preset).filter((p) => !controls.includes(p)) : [];
  if (missing.length) return `${name} cannot be applied here: this element does not offer ${missing.join(', ')}.`;
  if (preset === 'zoom-image' && target.framed !== true && target.framesItself !== true)
    return kind === 'image'
      ? `${name} needs a frame that clips the picture, or it would spill over what is around it: set overflow "clip" (Overflow: Clip) on the element around it, for all sizes and not undone at any size, first.`
      : `${name} needs a frame that clips the picture, and this component draws its picture in none, so it would spill over what is around it.`;
  return null;
}

const CLIPPING = ['hidden', 'clip'];
/** Whether a box clips what spills out of it at every size: set to for all sizes, and no size or container width sets it back. */
export function clipsOverflow(styles: ResponsiveStyles | undefined): boolean {
  if (!CLIPPING.includes(String(styles?.base?.overflow ?? ''))) return false;
  return Object.entries(styles ?? {}).every(
    ([key, rules]) =>
      key.includes(':') ||
      !rules ||
      typeof rules !== 'object' ||
      ((!Object.hasOwn(rules, 'overflow') || CLIPPING.includes(String(rules.overflow))) &&
        !/(^|[;{\s])overflow(-[xy])?\s*:/i.test(String(rules.customCss ?? '')))
  );
}

/**
 * Every problem with a definition's `clippedPictures`, as written: the picture parts its code draws in a frame that
 * clips them at every size (docs/themes.md). No tree says what code draws around a picture, so a theme's section
 * declares them, and Zoom image is offered on those alone. Each must be one of its parts, once, whose controls take
 * Zoom image; that the frame is really there is the source test's to say (tests/unit/section-paint.test.ts).
 */
export function clippedPicturesProblems(
  def: Pick<ComponentDefinition, 'kind' | 'parts' | 'tree'> & { clippedPictures?: unknown }
): string[] {
  const listed = def.clippedPictures;
  if (listed === undefined) return [];
  if (def.kind !== 'code') return ['only a code component declares clippedPictures; a managed design shows its frames in its own tree.'];
  if (!Array.isArray(listed) || listed.length > 20 || !listed.every((p) => typeof p === 'string'))
    return ['clippedPictures must be a list of at most 20 picture part IDs.'];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of listed as string[]) {
    const name = id.slice(0, 60);
    if (seen.has(id)) out.push(`clippedPictures names “${name}” twice.`);
    seen.add(id);
    const controls = Object.hasOwn(def.parts, id) ? (def.parts[id] as { styleControls?: unknown }).styleControls : undefined;
    if (!Object.hasOwn(def.parts, id)) out.push(`clippedPictures: “${name}” is not one of the component’s parts.`);
    else if (controls !== undefined && !(Array.isArray(controls) && controls.every((c) => typeof c === 'string')))
      out.push(`clippedPictures: “${name}” has no list of style controls.`);
    else if (hoverPresetProblem('zoom-image', { controls: partStyleControls(def, id), framed: true }))
      out.push(`clippedPictures: “${name}” is not a picture part whose controls take Zoom image.`);
  }
  return out;
}

/** How the assistant's style tools take the presets `offered`, for their descriptions. */
export const hoverPresetHelp = (offered: readonly HoverPreset[] = HOVER_PRESETS): string =>
  `hoverPreset applies a named hover effect in one step, at scope, with styles [] and no state: ${offered.map((p) => `"${p}" (${HOVER_PRESET_WORDS[p]})`).join(', ')}. "on": false removes those of its rules still at its values.`;

/** The style tools' hoverPreset parameter, as JSON Schema, offering `offered`. */
export const hoverPresetParam = (offered: readonly HoverPreset[] = HOVER_PRESETS) => ({
  type: 'object',
  properties: { preset: { type: 'string', enum: [...offered] }, on: { type: 'boolean' } },
  required: ['preset', 'on'],
  additionalProperties: false
});
