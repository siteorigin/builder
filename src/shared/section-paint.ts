/**
 * How a theme's code section paints its own text (#2200, #3809), as the section declares it in its manifest (`paint`,
 * docs/themes.md), for the element contrast check (pipeline/element-contrast). A code component's markup and stylesheet
 * are its own, so nothing else in a definition says what colour its words end up or what is behind them. The
 * declaration is the section's root: the elements on the way from it to each text it shows and each slot it renders,
 * with the classes and part hook (`so_o`) its markup gives each, and the colours, text styles, fades and positions its
 * stylesheet sets on them, rule by rule.
 *
 * - A rule is keyed by when it applies: `base` always; otherwise the options it needs, as `axis-option` joined by `+`,
 *   and a screen size after `@` (`@tablet` from tablet up, `@desktop`, `@phone` below tablet). The rules of each
 *   element come in the stylesheet's order, every one as strong as the element's own class (its conditions written in
 *   `:where()`), so a later one wins where both apply.
 * - Values are the style properties the Inspector writes, a colour as its site style (`{ token: 'color.text' }`), a
 *   text style as its ID.
 * - Left out: what paints no text and nothing behind it (layout, spacing, borders), and buttons and icons, which draw
 *   in their own colours.
 *
 * It is read only from a definition that renders exactly as a bundled theme ships it (engine/shipped-copy.ts
 * bundledPaint). tests/unit/section-paint.test.ts reads every bundled release's Svelte source and holds each
 * declaration to its markup and its stylesheet; the pack loader refuses one it can't read (paintProblems).
 */
import type { ScreenSize } from './responsive-scopes';
import { TEXT_TAGS, type ComponentDefinition, type StyleProps, type StyleValue } from './types';
import { validateStyleValue } from './styles';

/** One element of a section's markup, on the way to a text or a slot. */
export interface PaintNode {
  /** The tag it renders with; for a text whose tag a property picks, what it is when the property says nothing. */
  tag: string;
  /** The classes its markup always gives it, its own first. */
  classes: string[];
  /** The part whose override class it carries (`so_o`); for a list's part, its item's class too (`so_oi`). */
  part?: string;
  /** Its stylesheet's rules (see the comment at the top). */
  rules?: Record<string, StyleProps>;
  /**
   * The words it shows: a property's, or a field of its list's item; and the property that picks its tag, or for an
   * item's title (`itemHeading`), that its tag is one level below the section's `headingLevel` (shared/item-heading.ts).
   */
  text?: { prop?: string; field?: string; tagProp?: string; itemHeading?: boolean; rich?: boolean };
  /** Rendered once per item of this list property. */
  each?: string;
  /** The slot whose content it renders, and nothing else. */
  slot?: string;
  children?: PaintNode[];
}

type Size = ScreenSize;
/**
 * The screen sizes a rule for one is written at: a rule from tablet up applies on desktops too. Desktop's styles reach
 * wide screens as they read, so none is written for Wide.
 */
const FROM: Record<string, readonly Size[]> = { phone: ['phone'], tablet: ['tablet', 'desktop'], desktop: ['desktop'] };

/** A rule's key read: the options it needs, as `[axis, option]` (none for `base`), and the sizes it applies at (none: every size). Null when it can't be read. */
export function paintRuleKey(key: string): { options: [string, string][]; sizes?: readonly Size[] } | null {
  const at = key.split('@');
  if (at.length > 2) return null;
  const [when, size] = at;
  if (size !== undefined && !Object.hasOwn(FROM, size)) return null;
  const sizes = size === undefined ? undefined : FROM[size];
  if (when === 'base') return { options: [], sizes };
  const options: [string, string][] = [];
  for (const c of when.split('+')) {
    const dash = c.indexOf('-');
    if (dash <= 0 || dash === c.length - 1) return null;
    options.push([c.slice(0, dash), c.slice(dash + 1)]);
  }
  return { options, sizes };
}

/**
 * An element's rules for the options a placement chose (`option`), as one layer of styles: the rules that apply, a
 * later one winning where both do, as in the stylesheet. A later rule for every size wins over an earlier one for one
 * size too, so it is written into each size's styles already there. Null when a rule's key can't be read.
 */
export function paintStyles(rules: PaintNode['rules'], option: (axis: string) => string): Record<string, StyleProps> | null {
  const out: Record<string, StyleProps> = {};
  for (const [key, props] of Object.entries(rules ?? {})) {
    const read = paintRuleKey(key);
    if (!read) return null;
    if (!read.options.every(([axis, value]) => option(axis) === value)) continue;
    for (const scope of read.sizes ?? ['base', ...Object.keys(out).filter((s) => s !== 'base')]) out[scope] = { ...out[scope], ...props };
  }
  return out;
}

const MAX_DEPTH = 24;
const MAX_NODES = 400;
const MAX_RULES = 40;
const MAX_PROPS = 30;
const MAX_CHILDREN = 40;
const TAG = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const CLASS = /^-?[A-Za-z_][\w-]*$/;
const NODE_KEYS = new Set(['tag', 'classes', 'part', 'rules', 'text', 'each', 'slot', 'children']);
const TEXT_KEYS = new Set(['prop', 'field', 'tagProp', 'itemHeading', 'rich']);
const TEXT_TAG_SET = new Set<string>(TEXT_TAGS);

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const own = <T>(map: Record<string, T> | undefined, key: string): T | undefined => (map && Object.hasOwn(map, key) ? map[key] : undefined);
const short = (s: string) => s.slice(0, 60);
/** A value of a malformed declaration, said without asking it to describe itself. */
const say = (v: unknown) =>
  typeof v === 'string'
    ? short(v)
    : typeof v === 'number' || typeof v === 'boolean' || v === null || v === undefined
      ? String(v)
      : Array.isArray(v)
        ? 'a list'
        : typeof v === 'object'
          ? 'an object'
          : `a ${typeof v}`;
/** A value the Inspector's own check can be asked about: not null, and a number only when it is one. */
const styleValueShape = (v: unknown): boolean =>
  v !== null && (typeof v === 'number' ? Number.isFinite(v) : ['string', 'boolean', 'object'].includes(typeof v));

type PaintDef = Pick<ComponentDefinition, 'kind' | 'properties' | 'parts' | 'slots' | 'variantAxes'> & { paint?: unknown };

/**
 * Every problem with a definition's `paint`, as written, before anything reads it: its shape, the size of its tree,
 * rule keys and style values the contrast check can read, and the parts, properties, list fields, options and slots it
 * names, each one the definition has. Whether the section's code really paints that way is the source test's to say.
 */
export function paintProblems(def: PaintDef): string[] {
  if (def.paint === undefined) return [];
  if (def.kind !== 'code') return ['only a code component declares paint; a managed design is read from its own tree.'];
  const out: string[] = [];
  let nodes = 0;
  const walk = (node: unknown, at: string, depth: number, list: string | undefined): void => {
    if (out.length >= 20) return;
    if (++nodes > MAX_NODES) {
      if (nodes === MAX_NODES + 1) out.push(`paint describes more than ${MAX_NODES} elements.`);
      return;
    }
    if (depth > MAX_DEPTH) return void out.push(`paint nests elements more than ${MAX_DEPTH} deep.`);
    if (!isRecord(node)) return void out.push(`paint: ${at} is not an element.`);
    const extra = Object.keys(node).find((k) => !NODE_KEYS.has(k));
    if (extra) out.push(`paint: ${at} has “${short(extra)}”, which an element doesn’t take.`);
    const { tag, classes, part, rules, text, each, slot, children } = node;
    if (typeof tag !== 'string' || tag.length > 40 || !TAG.test(tag)) out.push(`paint: ${at} has no tag.`);
    if (
      !Array.isArray(classes) ||
      !classes.length ||
      classes.length > 12 ||
      !classes.every((c) => typeof c === 'string' && c.length <= 120 && CLASS.test(c))
    )
      return void out.push(`paint: ${at} has no list of class names, its own first.`);
    const here = depth === 0 ? `.${classes[0]}` : `${at} > .${classes[0]}`;
    if (each !== undefined) {
      if (depth === 0) out.push(`paint: the root can’t repeat over a list.`);
      else if (list !== undefined) out.push(`paint: ${here} repeats inside another repeat.`);
      else if (typeof each !== 'string' || own(def.properties, each)?.type !== 'list')
        out.push(`paint: ${here} repeats over “${say(each)}”, which is not a list property.`);
      else list = each;
    }
    if (part !== undefined) {
      const declared = typeof part === 'string' ? own(def.parts, part) : undefined;
      if (!declared) out.push(`paint: ${here} carries the part hook “${say(part)}”, which is not one of the component’s parts.`);
      else if (declared.list !== undefined && declared.list !== list)
        out.push(`paint: ${here} carries the part “${part}”, repeated for each item of “${declared.list}”, outside that list.`);
    }
    if (rules !== undefined) {
      if (!isRecord(rules) || Object.keys(rules).length > MAX_RULES)
        out.push(`paint: ${here}’s rules are not a map of at most ${MAX_RULES} rules.`);
      else {
        for (const [key, props] of Object.entries(rules)) {
          const read = paintRuleKey(key);
          if (!read)
            out.push(`paint: ${here} has a rule keyed “${short(key)}”, which is not “base” or options, and a screen size after “@”.`);
          for (const [axis, option] of read?.options ?? [])
            if (!own(own(def.variantAxes, axis)?.options, option))
              out.push(`paint: ${here} has a rule for “${short(axis)}-${short(option)}”, which is not one of the component’s options.`);
          if (!isRecord(props) || Object.keys(props).length > MAX_PROPS)
            out.push(`paint: ${here}’s rule “${short(key)}” is not a map of style properties.`);
          else
            for (const [prop, value] of Object.entries(props)) {
              const problem = styleValueShape(value) ? validateStyleValue(prop, value as StyleValue) : 'not a style value.';
              if (problem) out.push(`paint: ${here}’s rule “${short(key)}” sets ${short(prop)}: ${problem}`);
            }
        }
        // A text style sets a size and a weight: with either set as well, which shows depends on where each is set, and
        // the check reads both as unknown, so may let pale small words pass.
        const sets = (prop: string) => Object.values(rules).some((r) => isRecord(r) && r[prop] !== undefined);
        if (sets('textStyle') && (sets('fontSize') || sets('fontWeight')))
          out.push(`paint: ${here} sets a text style and a size or weight of its own, so the check can’t tell which shows.`);
      }
    }
    if (text !== undefined) {
      if (!isRecord(text)) out.push(`paint: ${here}’s text is not a description of the words it shows.`);
      else {
        const bad = Object.keys(text).find((k) => !TEXT_KEYS.has(k));
        if (bad) out.push(`paint: ${here}’s text has “${short(bad)}”, which a text doesn’t take.`);
        const { prop, field, tagProp, itemHeading, rich } = text;
        if ((prop === undefined) === (field === undefined))
          out.push(`paint: ${here} shows neither one property nor one field of its list’s items.`);
        let shown: { type: string } | undefined;
        if (prop !== undefined && (typeof prop !== 'string' || !(shown = own(def.properties, prop))))
          out.push(`paint: ${here} shows “${say(prop)}”, which is not one of the component’s properties.`);
        if (field !== undefined) {
          const listed = list !== undefined ? own(def.properties, list) : undefined;
          const fields = listed?.type === 'list' ? listed.fields : undefined;
          if (list === undefined) out.push(`paint: ${here} shows a field of an item outside a repeat.`);
          else if (typeof field !== 'string' || !(shown = own(fields, field)))
            out.push(`paint: ${here} shows “${say(field)}”, which is not a field of “${list}” items.`);
        }
        // Only words the check can read: plain text, or rich text where it says so.
        if (shown && (rich === true ? shown.type !== 'richtext' : shown.type !== 'string' && shown.type !== 'enum'))
          out.push(`paint: ${here} shows a ${shown.type} property, which is not ${rich === true ? 'rich text' : 'plain words'}.`);
        if (typeof tag === 'string' && !TEXT_TAG_SET.has(tag))
          out.push(`paint: ${here} shows words in a <${short(tag)}>, which is not a text’s tag.`);
        const chooses = typeof tagProp === 'string' ? own(def.properties, tagProp) : undefined;
        if (tagProp !== undefined && !chooses)
          out.push(`paint: ${here}’s tag comes from “${say(tagProp)}”, which is not one of the component’s properties.`);
        else if (
          chooses &&
          (chooses.type !== 'enum' || !Array.isArray(chooses.options) || !chooses.options.every((o) => TEXT_TAG_SET.has(o?.value)))
        )
          out.push(`paint: ${here}’s tag comes from “${tagProp}”, which is not a choice of text tags.`);
        if (itemHeading !== undefined && itemHeading !== true) out.push(`paint: ${here}’s itemHeading is not true.`);
        if (itemHeading && tagProp !== undefined)
          out.push(`paint: ${here}’s tag comes from both a property and the section’s heading level.`);
        if (rich !== undefined && rich !== true) out.push(`paint: ${here}’s rich is not true.`);
      }
    }
    if (slot !== undefined && (typeof slot !== 'string' || !own(def.slots, slot)))
      out.push(`paint: ${here} renders “${say(slot)}”, which is not one of the component’s slots.`);
    if (text !== undefined && slot !== undefined) out.push(`paint: ${here} shows both words and a slot.`);
    if (children === undefined) return;
    if (!Array.isArray(children) || children.length > MAX_CHILDREN)
      return void out.push(`paint: ${here}’s children are not a list of at most ${MAX_CHILDREN} elements.`);
    if ((text !== undefined || slot !== undefined) && children.length)
      return void out.push(`paint: ${here} shows words or a slot, so holds no other elements.`);
    for (const child of children) walk(child, here, depth + 1, list);
  };
  walk(def.paint, 'the root', 0, undefined);
  return out;
}
