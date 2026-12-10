/**
 * Figma variables from a saved `/v1/files/:key/variables/local` response (#5375), read into the saved-styles shape the
 * DTCG import makes (shared/dtcg.ts), so Site styles reviews and applies them the same way: one `token.applyPreset`,
 * one change and one Undo.
 *
 * The author picks one of the file's own collections and one of its modes; a second mode can give the site's dark
 * palette its colors. Each variable's value in that mode is followed through its aliases to a value: within the
 * collection in the mode picked, and in another collection in its mode of the same name, else its default mode. An
 * extended collection's variables take its own values where it overrides them, else those of the mode it extends. A
 * variable from a library the export doesn't include, a loop, or a mode with no value leaves the variable out, said by
 * its name with the reason.
 *
 * What comes in: colors, numbers used for spacing or corners (by the theme's style their name gives, the words in their
 * name, or their scopes in Figma), and text used as a font family. Names are Figma's, `/` between groups, matched to
 * the theme's styles as DTCG paths are: `color/brand` sets the theme's brand color.
 */
import type { DarkColorValue } from './types';
import { dtcgColor, mapImportTokens, type DtcgImport, type DtcgSkip, type DtcgThemeToken, type ImportEntry } from './dtcg';

/** The most variables, and collections, a file may hold: past them it is not read, rather than read in part. */
export const FIGMA_MAX_VARIABLES = 10_000;
const MAX_COLLECTIONS = 500;
/** The most modes of a collection read (Figma allows far fewer). */
const MAX_MODES = 100;
/** The most variables of one collection imported; the rest are left out, said once (as DTCG_MAX_TOKENS). */
const MAX_IMPORTED = 2000;
/** The most dark colors a saved style holds (shared/style-preset.ts). */
const MAX_DARK = 400;
/** The longest variable name read. */
const MAX_NAME = 300;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export interface FigmaMode {
  id: string;
  name: string;
}

/** A collection the import can take. */
export interface FigmaCollection {
  id: string;
  name: string;
  modes: FigmaMode[];
  defaultModeId: string;
  /** How many variables it holds. */
  variables: number;
}

interface Variable {
  id: string;
  name: string;
  collectionId: string;
  type: string;
  values: Record<string, unknown>;
  /** Its scopes in Figma, or null when it has none listed. */
  scopes: string[] | null;
  description?: string;
  deleted: boolean;
}

interface Mode extends FigmaMode {
  /** In an extended collection, the mode of the collection it extends that this one extends. */
  parentId?: string;
}

interface Collection {
  id: string;
  name: string;
  modes: Mode[];
  defaultModeId: string;
  remote: boolean;
  deleted: boolean;
  extension: boolean;
  /** The collection an extended one extends. */
  parentId: string | null;
  /** An extended collection's own values for variables it inherits: by variable, then by its mode. */
  overrides: Record<string, unknown>;
  /** Its variables in Figma's order (an extended collection's inherited ones too). */
  variableIds: string[];
}

/** One collection a pass reads variables of in a mode: the collection picked, and each it extends. */
interface Level {
  id: string;
  modeId: string;
  collection: Collection;
}

/**
 * The collections whose variables `c` holds in its mode `modeId`, nearest first: itself, then each it extends with the
 * mode it extends there; or why an extended one can't be read.
 */
function levelsOf(byId: ReadonlyMap<string, Collection>, c: Collection, modeId: string): Level[] | string {
  const levels: Level[] = [{ id: c.id, modeId, collection: c }];
  const seen = new Set([c.id]);
  for (let at = c, mode = modeId; at.extension;) {
    if (!at.parentId) return 'It extends a collection the file doesn’t name.';
    if (seen.has(at.parentId)) return 'It extends itself in a loop.';
    const m = at.modes.find((x) => x.id === mode)!;
    if (!m.parentId) return `Its ${m.name} mode doesn’t say which mode it extends.`;
    seen.add(at.parentId);
    // Its inherited values, and those of each collection further up, are in the collection it extends.
    const parent = byId.get(at.parentId);
    if (!parent) return 'It extends a collection the file doesn’t include.';
    if (!parent.modes.some((x) => x.id === m.parentId)) return `Its ${m.name} mode extends a mode the collection it extends doesn’t have.`;
    levels.push({ id: parent.id, modeId: m.parentId, collection: parent });
    at = parent;
    mode = m.parentId;
  }
  return levels;
}

/** A Figma variables export, read: the collections offered, and every variable an alias may lead to. */
export interface FigmaVariables {
  collections: FigmaCollection[];
  /** Collections not offered, and why. */
  excluded: { name: string; reason: string }[];
  /** Every variable and collection of the file by ID, those not offered too: aliases lead into them. */
  variables: ReadonlyMap<string, Variable>;
  collectionsById: ReadonlyMap<string, Collection>;
  /** Entries of the file that are not variables this import can read, by ID. */
  unreadable: ReadonlySet<string>;
}

/** What the author picks: a collection, the mode for the site's styles, and a mode for its dark palette. */
export interface FigmaChoice {
  collectionId: string;
  modeId: string;
  darkModeId: string | null;
}

/** The `meta` of a Figma variables response, or null when `v` is not one. */
function metaOf(v: Record<string, unknown>): Record<string, unknown> | null {
  const meta = isRecord(v.meta) ? v.meta : v;
  if (!isRecord(meta.variables) || !isRecord(meta.variableCollections)) return null;
  // A DTCG file may have groups with these names: Figma's collections have modes, and its variables values by mode.
  const collections = Object.values(meta.variableCollections);
  const variables = Object.values(meta.variables);
  const figma =
    collections.some((c) => isRecord(c) && Array.isArray(c.modes)) ||
    variables.some((x) => isRecord(x) && isRecord(x.valuesByMode) && typeof x.resolvedType === 'string');
  // Empty, they are Figma's only inside its response (empty DTCG groups may have these names too).
  return figma || (!collections.length && !variables.length && isRecord(v.meta) && typeof v.status === 'number') ? meta : null;
}

const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() && v.length <= max ? v : null);

/**
 * The Figma variables `json` holds (a `/variables/local` response, or its `meta`); null when it is not one, so it can be
 * read as a DTCG file; or why it can't be read.
 */
export function figmaVariablesOf(json: unknown): FigmaVariables | { error: string } | null {
  if (!isRecord(json)) return null;
  if (json.error === true && typeof json.status === 'number') {
    const message = typeof json.message === 'string' && json.message.trim() ? `: ${json.message.trim().slice(0, 200)}` : '';
    return { error: `This is an error Figma answered with (${json.status}${message}), not the file’s variables.` };
  }
  const meta = metaOf(json);
  if (!meta) return null;
  const rawCollections = meta.variableCollections as Record<string, unknown>;
  const rawVariables = meta.variables as Record<string, unknown>;
  const collectionIds = Object.keys(rawCollections);
  const variableIds = Object.keys(rawVariables);
  if (variableIds.length > FIGMA_MAX_VARIABLES || collectionIds.length > MAX_COLLECTIONS)
    return {
      error: `The file has more than ${FIGMA_MAX_VARIABLES} variables or ${MAX_COLLECTIONS} collections, more than this import reads.`
    };

  const variables = new Map<string, Variable>();
  const unreadable = new Set<string>();
  for (const id of variableIds) {
    const v = rawVariables[id];
    const name = isRecord(v) ? text(v.name, MAX_NAME) : null;
    if (
      !isRecord(v) ||
      !name ||
      typeof v.variableCollectionId !== 'string' ||
      typeof v.resolvedType !== 'string' ||
      !isRecord(v.valuesByMode)
    ) {
      unreadable.add(id);
      continue;
    }
    variables.set(id, {
      id,
      name: name.trim(),
      collectionId: v.variableCollectionId,
      type: v.resolvedType,
      values: v.valuesByMode,
      scopes: Array.isArray(v.scopes) ? v.scopes.filter((x): x is string => typeof x === 'string') : null,
      ...(typeof v.description === 'string' && v.description.trim() ? { description: v.description.trim() } : {}),
      deleted: v.deletedButReferenced === true
    });
  }

  const collectionsById = new Map<string, Collection>();
  for (const id of collectionIds) {
    const c = rawCollections[id];
    if (!isRecord(c) || !Array.isArray(c.modes)) continue;
    const modes = c.modes.slice(0, MAX_MODES).flatMap((m): Mode[] =>
      isRecord(m) && typeof m.modeId === 'string' && typeof m.name === 'string'
        ? [
            {
              id: m.modeId,
              name: m.name.trim().slice(0, 100) || m.modeId.slice(0, 100),
              ...(typeof m.parentModeId === 'string' ? { parentId: m.parentModeId } : {})
            }
          ]
        : []
    );
    if (!modes.length) continue;
    const extension = c.isExtension === true;
    const ids = (x: unknown) => (Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string') : null);
    const inherited = extension ? ids(c.inheritedVariableIds) : null;
    const own = extension ? ids(c.localVariableIds) : null;
    // An extended collection's variables are those it inherits and its own, however the file lists them.
    const listed = inherited || own ? [...(ids(c.variableIds) ?? []), ...(inherited ?? []), ...(own ?? [])] : ids(c.variableIds);
    collectionsById.set(id, {
      id,
      name: (typeof c.name === 'string' && c.name.trim().slice(0, 100)) || 'Untitled collection',
      modes,
      defaultModeId: modes.some((m) => m.id === c.defaultModeId) ? (c.defaultModeId as string) : modes[0].id,
      remote: c.remote === true,
      deleted: c.deletedButReferenced === true,
      extension,
      parentId: extension && typeof c.parentVariableCollectionId === 'string' ? c.parentVariableCollectionId : null,
      overrides: extension && isRecord(c.variableOverrides) ? c.variableOverrides : {},
      // Figma's order, each once; a collection that lists none has every variable that names it, in the file's order.
      variableIds: [...new Set(listed ?? variableIds.filter((v) => variables.get(v)?.collectionId === id))]
    });
  }

  const collections: FigmaCollection[] = [];
  const excluded: FigmaVariables['excluded'] = [];
  for (const c of collectionsById.values()) {
    if (c.deleted) continue;
    if (c.remote) {
      excluded.push({ name: c.name, reason: 'It comes from a library: import the library file’s own variables to take it.' });
      continue;
    }
    // An extended collection is read through each collection it extends, in each of its modes.
    let levels: Level[] | string = [];
    for (const m of c.modes) if (typeof (levels = levelsOf(collectionsById, c, m.id)) === 'string') break;
    if (typeof levels === 'string') {
      excluded.push({ name: c.name, reason: levels });
      continue;
    }
    const from = new Set(levels.map((l) => l.id));
    collections.push({
      id: c.id,
      name: c.name,
      modes: c.modes.map((m) => ({ id: m.id, name: m.name })),
      defaultModeId: c.defaultModeId,
      variables: c.variableIds.filter((v) => {
        const x = variables.get(v);
        return !x || (from.has(x.collectionId) && !x.deleted);
      }).length
    });
  }
  if (!collections.length) {
    const why = excluded.slice(0, 5).map((x) => `“${x.name}”: ${x.reason}`);
    return {
      error: why.length
        ? `None of the file’s variable collections can be imported. ${why.join(' ')}`
        : 'The file has no variable collections to import.'
    };
  }
  return { collections, excluded, variables, collectionsById, unreadable };
}

/**
 * `want` made a choice `model` can take: its collection, else the first; its mode, else the collection's default; and
 * its dark mode when that is another of the collection's modes.
 */
export function figmaChoice(model: FigmaVariables, want: Partial<FigmaChoice> = {}): FigmaChoice | null {
  const collection = model.collections.find((c) => c.id === want.collectionId) ?? model.collections[0];
  if (!collection) return null;
  const modeId = collection.modes.some((m) => m.id === want.modeId) ? want.modeId! : collection.defaultModeId;
  const darkModeId =
    want.darkModeId && want.darkModeId !== modeId && collection.modes.some((m) => m.id === want.darkModeId) ? want.darkModeId : null;
  return { collectionId: collection.id, modeId, darkModeId };
}

// ---------------------------------------------------------------------------
// Aliases
// ---------------------------------------------------------------------------

/**
 * A variable's value in a pass, or why it has none: said of the variable itself (`reason`), and of a variable that
 * leads to it (`at`, the variable the chain ends at: `own` when that is the next one, `far` when it is further on).
 */
type Resolved = { ok: true; value: unknown } | { ok: false; reason: string; at: string; own: string; far: string };

/** The most steps of a loop a reason names. */
const LOOP_SHOWN = 8;

/** A variable's name as a reason says it: a long one cut short. */
const named = (name: string) => `“${name.length > 80 ? `${name.slice(0, 79)}…` : name}”`;

const TYPE_WORDS: Record<string, string> = { COLOR: 'a color', FLOAT: 'a number', STRING: 'text', BOOLEAN: 'true or false' };
const typeWords = (type: string) => TYPE_WORDS[type] ?? 'another kind of variable';

/** The target of a Figma alias, or null when `v` is a value. */
const aliasOf = (v: unknown): string | null => (isRecord(v) && v.type === 'VARIABLE_ALIAS' && typeof v.id === 'string' ? v.id : null);

/** A subscribed library variable's ID (`VariableID:<key>/<node>`), as an alias names one. */
const isLibraryId = (id: string) => /^VariableID:[0-9a-f]{16,}\//i.test(id);

/** Why an alias to `id`, a variable the file has no readable entry for, leads nowhere: what it follows. */
function missing(model: FigmaVariables, id: string): string {
  if (model.unreadable.has(id)) return 'a variable whose entry in the file this import can’t read';
  if (isLibraryId(id)) return 'a variable from a Figma library that this export doesn’t include';
  return 'a variable the file doesn’t have';
}

/** What a reason says of the variable after it, `next`: the variable the chain ends at, or one leading there. */
const leadsTo = (r: Extract<Resolved, { ok: false }>, next: string) => (r.at === next ? r.own : r.far);

/**
 * Follows aliases from a variable to a value in one pass: in the chosen collection its mode `modeId` (an extended
 * collection's own value, else the value in the mode it extends); in another, its mode named as that one is (when one
 * alone is), else its default mode. Each variable is walked once in a pass, and a reason names the variable where the
 * chain ends, and a fixed number of steps.
 */
function resolver(model: FigmaVariables, collectionId: string, modeId: string) {
  const chosen = model.collectionsById.get(collectionId)!;
  const modeName = chosen.modes.find((m) => m.id === modeId)!.name.toLowerCase();
  // Checked when the collection was offered.
  const levels = levelsOf(model.collectionsById, chosen, modeId) as Level[];
  const levelOf = new Map(levels.map((l, i) => [l.id, i]));
  /** The mode each other collection's variables are read in, or why they can't be. */
  const modes = new Map<string, { mode: FigmaMode } | { reason: string }>();
  const modeOf = (v: Variable): { mode: FigmaMode } | { reason: string } => {
    const c = model.collectionsById.get(v.collectionId);
    if (!c) {
      // A collection the file doesn't hold: a variable with one value still has it.
      const keys = Object.keys(v.values);
      return keys.length === 1 ? { mode: { id: keys[0], name: keys[0].slice(0, 100) } } : { reason: 'its collection isn’t in the file' };
    }
    let m = modes.get(v.collectionId);
    if (!m) {
      const same = c.modes.filter((x) => x.name.toLowerCase() === modeName);
      m = { mode: same.length === 1 ? same[0] : c.modes.find((x) => x.id === c.defaultModeId)! };
      modes.set(v.collectionId, m);
    }
    return m;
  };
  const fail = (v: Variable, reason: string, own: string, far: string): Resolved => ({
    ok: false,
    reason,
    at: v.id,
    own,
    far: `which leads to ${named(v.name)}, ${far}`
  });
  const noValue = (v: Variable, mode: string) =>
    fail(v, `It has no value in the ${mode} mode.`, `which has no value in the ${mode} mode`, `with no value in the ${mode} mode`);
  /** A variable's own value in the pass, before its alias is followed. */
  const valueOf = (v: Variable): { raw: unknown } | { failed: Resolved } => {
    const at = levelOf.get(v.collectionId);
    if (at !== undefined) {
      // The collection picked, or one it extends: the nearest extended collection's own value, else its value in the mode
      // extended (by mode ID, which says which collection's it is).
      for (const l of levels) {
        const o = l.collection.overrides[v.id];
        if (isRecord(o) && Object.hasOwn(o, l.modeId)) return { raw: o[l.modeId] };
        if (Object.hasOwn(v.values, l.modeId)) return { raw: v.values[l.modeId] };
      }
      const l = levels[at];
      return { failed: noValue(v, l.collection.modes.find((m) => m.id === l.modeId)!.name) };
    }
    const mode = modeOf(v);
    if ('reason' in mode)
      return {
        failed: fail(
          v,
          `Its value can’t be read: ${mode.reason}.`,
          `whose value can’t be read: ${mode.reason}`,
          `whose value can’t be read: ${mode.reason}`
        )
      };
    return Object.hasOwn(v.values, mode.mode.id) ? { raw: v.values[mode.mode.id] } : { failed: noValue(v, mode.mode.name) };
  };

  const memo = new Map<string, Resolved>();
  return (start: string): Resolved => {
    const walk: string[] = [];
    const at = new Map<string, number>();
    let cur = start;
    for (;;) {
      if (memo.has(cur)) break;
      const seen = at.get(cur);
      if (seen !== undefined) {
        // A loop: each variable on it says the loop from itself, and those leading into it come after.
        const loop = walk.slice(seen);
        loop.forEach((p, i) => {
          const n = loop.length + 1;
          const shown = Array.from({ length: Math.min(n, LOOP_SHOWN) }, (_, k) =>
            named(model.variables.get(loop[(i + k) % loop.length])!.name)
          );
          if (n > LOOP_SHOWN) shown.push('…');
          memo.set(
            p,
            fail(
              model.variables.get(p)!,
              `It refers to itself in a loop: ${shown.join(' → ')}.`,
              'which refers to itself in a loop',
              'which refers to itself in a loop'
            )
          );
        });
        walk.length = seen;
        break;
      }
      const v = model.variables.get(cur)!;
      const got = valueOf(v);
      if ('failed' in got) {
        memo.set(cur, got.failed);
        break;
      }
      const target = aliasOf(got.raw);
      if (target === null) {
        memo.set(cur, { ok: true, value: got.raw });
        break;
      }
      const t = model.variables.get(target);
      if (!t) {
        const what = missing(model, target);
        memo.set(cur, fail(v, `It follows ${what}, so its value isn’t known.`, `which follows ${what}`, `which follows ${what}`));
        break;
      }
      // Figma links only variables of one kind: a chain that changes kind leads to no value of this one's.
      if (t.type !== v.type) {
        memo.set(
          cur,
          fail(
            v,
            `It is ${typeWords(v.type)} but follows ${named(t.name)}, which is ${typeWords(t.type)}.`,
            `which is ${typeWords(v.type)} but follows ${named(t.name)}, ${typeWords(t.type)}`,
            `${typeWords(v.type)} that follows ${named(t.name)}, ${typeWords(t.type)}`
          )
        );
        break;
      }
      at.set(cur, walk.length);
      walk.push(cur);
      cur = target;
    }
    // Each variable walked follows the next: its answer is that one's.
    for (let i = walk.length - 1; i >= 0; i--) {
      const p = walk[i];
      const next = memo.get(cur)!;
      memo.set(p, next.ok ? next : { ...next, reason: `It follows ${named(model.variables.get(cur)!.name)}, ${leadsTo(next, cur)}.` });
      cur = p;
    }
    return memo.get(start)!;
  };
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

/** Scopes that put a number to spacing or a corner's size. */
const SIZE_SCOPES = new Set(['GAP', 'CORNER_RADIUS', 'WIDTH_HEIGHT']);
/** Steps of a name that say text is a font family. */
const FAMILY_STEPS = /^(family|families|font-family|font-families|fontfamily|typeface|typefaces)$/i;
const FONT_STEPS = /^(font|fonts|typography)$/i;

/** Whether a variable's scopes leave it free for any use: none listed, or all of them. */
const anyScope = (scopes: string[] | null) => !scopes || !scopes.length || scopes.includes('ALL_SCOPES');

type Srgb = { colorSpace: 'srgb'; components: unknown[]; alpha: unknown };

/** A Figma color (`{ r, g, b, a }` from 0 to 1) as the DTCG import reads one. */
function colorValue(v: unknown): Srgb | null {
  if (!isRecord(v) || ![v.r, v.g, v.b].every((c) => typeof c === 'number')) return null;
  return { colorSpace: 'srgb', components: [v.r, v.g, v.b], alpha: v.a === undefined ? 1 : v.a };
}

/**
 * A composed color (Figma's `{ color, opacity }`, an opacity percentage, either or both an alias), each part followed in
 * the pass's mode, as the DTCG import reads a color: the color's own alpha scaled by the opacity.
 */
function composedColor(
  v: Record<string, unknown>,
  model: FigmaVariables,
  resolve: (id: string) => Resolved
): { ok: true; value: Srgb } | { ok: false; reason: string } {
  const part = (x: unknown, type: string, what: string): { ok: true; value: unknown } | { ok: false; reason: string } => {
    const id = aliasOf(x);
    if (id === null) return { ok: true, value: x };
    const t = model.variables.get(id);
    if (!t) return { ok: false, reason: `Its ${what} follows ${missing(model, id)}, so its value isn’t known.` };
    if (t.type !== type) return { ok: false, reason: `Its ${what} follows ${named(t.name)}, which is ${typeWords(t.type)}.` };
    const r = resolve(id);
    return r.ok ? r : { ok: false, reason: `Its ${what} follows ${named(t.name)}, ${leadsTo(r, id)}.` };
  };
  const color = part(v.color, 'COLOR', 'color');
  if (!color.ok) return color;
  // One composed color made from another is not read: its own color must be a color.
  const rgb = colorValue(color.value);
  if (!rgb) return { ok: false, reason: 'Its color isn’t one this import reads.' };
  const opacity = part(v.opacity, 'FLOAT', 'opacity');
  if (!opacity.ok) return opacity;
  if (typeof opacity.value !== 'number' || !Number.isFinite(opacity.value)) return { ok: false, reason: 'Its opacity is not a number.' };
  // A percentage, which Figma holds to 0 to 100.
  const pct = Math.min(100, Math.max(0, opacity.value));
  return { ok: true, value: { ...rgb, alpha: typeof rgb.alpha === 'number' ? (rgb.alpha * pct) / 100 : rgb.alpha } };
}

/** A variable of the collection, its value in the pass's mode, as the mapper takes it, or why it is left out. */
function entryOf(v: Variable, model: FigmaVariables, resolve: (id: string) => Resolved): ImportEntry | DtcgSkip {
  const path = v.name;
  const r = resolve(v.id);
  if (!r.ok) return { path, reason: r.reason };
  const segments = v.name
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);
  const base = { sourceId: v.id, path, segments, ...(v.description ? { description: v.description } : {}) };
  if (v.type === 'COLOR') {
    const plain = colorValue(r.value);
    if (plain) return { ...base, type: 'color', value: plain };
    if (isRecord(r.value) && Object.hasOwn(r.value, 'color') && Object.hasOwn(r.value, 'opacity')) {
      const composed = composedColor(r.value, model, resolve);
      return composed.ok ? { ...base, type: 'color', value: composed.value } : { path, reason: composed.reason };
    }
    return { path, reason: 'Its color isn’t one this import reads.' };
  }
  if (v.type === 'FLOAT') {
    if (typeof r.value !== 'number') return { path, reason: 'Its value is not a number.' };
    const scopes = v.scopes;
    if (!anyScope(scopes) && !scopes!.some((s) => SIZE_SCOPES.has(s)))
      return { path, reason: 'Its scopes in Figma use it for something other than spacing or corners, which are the sizes imported.' };
    // Figma's sizes are pixels. Its scopes place it when neither the theme nor its name does, when they say one use
    // alone: gaps, or corners (gaps and widths might as well be a size of something).
    const only = scopes?.length === 1 ? scopes[0] : null;
    return {
      ...base,
      type: 'dimension',
      value: { value: r.value, unit: 'px' },
      ...(only === 'GAP' ? { hint: 'space' } : only === 'CORNER_RADIUS' ? { hint: 'radius' } : {})
    };
  }
  if (v.type === 'STRING') {
    const family = v.scopes?.includes('FONT_FAMILY') || (anyScope(v.scopes) && segments.some((s) => FAMILY_STEPS.test(s)));
    if (!family)
      return {
        path,
        reason: 'Text variables are imported only as font families: give it the Font family scope in Figma, or name it under font-family.'
      };
    if (typeof r.value !== 'string') return { path, reason: 'Its value is not text.' };
    // `font/family/body` names the theme's `font.body`: the step saying it is a family says nothing more.
    const steps =
      FONT_STEPS.test(segments[0] ?? '') && segments.length > 2 && FAMILY_STEPS.test(segments[1])
        ? [segments[0], ...segments.slice(2)]
        : segments;
    return { ...base, segments: steps, type: 'fontFamily', value: r.value };
  }
  if (v.type === 'BOOLEAN') return { path, reason: 'True or false variables are not imported.' };
  return { path, reason: `“${v.type.slice(0, 30)}” variables are not imported.` };
}

// ---------------------------------------------------------------------------
// Importing a collection
// ---------------------------------------------------------------------------

/**
 * The variables of the collection `choice` names, in its mode, as saved styles for a site on a theme with styles
 * `theme`, with what was left out. With a dark mode, each color brought in takes that mode's value in the dark palette,
 * which the site gets (`mode`: how visitors get it, as #5372's dark file sets it) when any color does.
 */
export function importFigmaVariables(
  model: FigmaVariables,
  choice: FigmaChoice,
  theme: readonly DtcgThemeToken[],
  mode: 'system' | 'toggle'
): DtcgImport | { error: string } {
  const collection = model.collectionsById.get(choice.collectionId);
  if (!collection || !model.collections.some((c) => c.id === collection.id)) return { error: 'The file has no such collection to import.' };
  const light = collection.modes.find((m) => m.id === choice.modeId);
  if (!light) return { error: `“${collection.name}” has no such mode.` };
  const dark = choice.darkModeId && choice.darkModeId !== light.id ? collection.modes.find((m) => m.id === choice.darkModeId) : undefined;

  const entries: (ImportEntry | DtcgSkip)[] = [];
  const resolve = resolver(model, collection.id, light.id);
  // Its own variables, and an extended collection's inherited ones.
  const from = new Set((levelsOf(model.collectionsById, collection, light.id) as Level[]).map((l) => l.id));
  let count = 0;
  for (const id of collection.variableIds) {
    const v = model.variables.get(id);
    // Deleted in Figma, it is kept only for what still uses it: an alias may lead to it, but it isn't imported.
    if (v?.deleted) continue;
    if (v && !from.has(v.collectionId)) continue;
    count++;
    if (count > MAX_IMPORTED) {
      entries.push({
        path: v?.name ?? id,
        reason: `The collection has more than ${MAX_IMPORTED} variables: this one and the rest were not read.`
      });
      break;
    }
    entries.push(
      v
        ? entryOf(v, model, resolve)
        : {
            path: id.slice(0, 80),
            reason: model.unreadable.has(id)
              ? 'Its entry in the file is not a variable this import can read.'
              : 'The collection lists it, but the file doesn’t have it.'
          }
    );
  }
  if (!count) return { error: `“${collection.name}” has no variables to import.` };
  const out = mapImportTokens(entries, count, theme, {
    unplaced:
      'Only spacing and corner sizes are imported: put this variable in a group named spacing or radius, or give it only the Gap or only the Corner radius scope in Figma.'
  });
  if (!dark) return out;

  // The dark palette: each color brought in, by the variable it came from, takes its value in the dark mode.
  const resolveDark = resolver(model, collection.id, dark.id);
  const darkOverrides: Record<string, DarkColorValue> = {};
  let n = 0;
  for (const m of out.mapped) {
    if (m.group !== 'color') continue;
    const v = model.variables.get(m.sourceId)!;
    const path = `${v.name} (${dark.name})`;
    const e = entryOf(v, model, resolveDark);
    const value = 'reason' in e ? { ok: false as const, reason: e.reason } : dtcgColor(e.value);
    if (!value.ok) {
      out.skipped.push({ path, reason: value.reason });
      continue;
    }
    if (++n > MAX_DARK) {
      out.skipped.push({ path, reason: `A dark palette takes at most ${MAX_DARK} colors from one import.` });
      continue;
    }
    darkOverrides[m.id] = value.value;
  }
  if (n) {
    out.styles.darkOverrides = darkOverrides;
    out.styles.colorSchemeMode = mode;
  }
  return out;
}
