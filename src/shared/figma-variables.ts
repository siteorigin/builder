/**
 * Figma variables from a saved `/v1/files/:key/variables/local` response (#5375), read into the saved-styles shape the
 * DTCG import makes (shared/dtcg.ts), so Site styles reviews and applies them the same way: one `token.applyPreset`,
 * one change and one Undo.
 *
 * The author picks one of the file's own collections and one of its modes; a second mode can give the site's dark
 * palette its colors. Each variable's value in that mode is followed through its aliases to a value: within the
 * collection in the mode picked, and in another collection in its mode of the same name, else its default mode. A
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

interface Collection {
  id: string;
  name: string;
  modes: FigmaMode[];
  defaultModeId: string;
  remote: boolean;
  extension: boolean;
  deleted: boolean;
  /** Its variables in Figma's order. */
  variableIds: string[];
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
  return figma || (!collections.length && !variables.length && v.meta !== undefined) ? meta : null;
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
    const modes = c.modes.flatMap((m): FigmaMode[] =>
      isRecord(m) && typeof m.modeId === 'string' && typeof m.name === 'string'
        ? [{ id: m.modeId, name: m.name.trim().slice(0, 100) || m.modeId }]
        : []
    );
    if (!modes.length) continue;
    const listed = Array.isArray(c.variableIds) ? c.variableIds.filter((x): x is string => typeof x === 'string') : null;
    collectionsById.set(id, {
      id,
      name: (typeof c.name === 'string' && c.name.trim().slice(0, 100)) || 'Untitled collection',
      modes,
      defaultModeId: modes.some((m) => m.id === c.defaultModeId) ? (c.defaultModeId as string) : modes[0].id,
      remote: c.remote === true,
      extension: c.isExtension === true,
      deleted: c.deletedButReferenced === true,
      // Figma's order, each once; a collection that lists none has every variable that names it, in the file's order.
      variableIds: [...new Set(listed ?? variableIds.filter((v) => variables.get(v)?.collectionId === id))]
    });
  }

  const collections: FigmaCollection[] = [];
  const excluded: FigmaVariables['excluded'] = [];
  for (const c of collectionsById.values()) {
    if (c.deleted) continue;
    if (c.remote) excluded.push({ name: c.name, reason: 'It comes from a library: import the library file’s own variables to take it.' });
    else if (c.extension) excluded.push({ name: c.name, reason: 'It extends another collection, which this import doesn’t read yet.' });
    else
      collections.push({
        id: c.id,
        name: c.name,
        modes: c.modes,
        defaultModeId: c.defaultModeId,
        variables: c.variableIds.filter((v) => {
          const x = variables.get(v);
          return !x || (x.collectionId === c.id && !x.deleted);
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

type Resolved = { ok: true; value: unknown; type: string } | { ok: false; reason: string; leads: string };

/** The most steps of a loop a reason names. */
const LOOP_SHOWN = 8;

/** A variable's name as a reason says it: a long one cut short. */
const named = (name: string) => `“${name.length > 80 ? `${name.slice(0, 79)}…` : name}”`;

/** The target of a Figma alias, or null when `v` is a value. */
const aliasOf = (v: unknown): string | null => (isRecord(v) && v.type === 'VARIABLE_ALIAS' && typeof v.id === 'string' ? v.id : null);

/** A subscribed library variable's ID (`VariableID:<key>/<node>`), as an alias names one. */
const isLibraryId = (id: string) => /^VariableID:[0-9a-f]{16,}\//i.test(id);

/**
 * Follows aliases from a variable to a value in one pass: in the chosen collection its mode `modeId`; in another, its
 * mode named as that one is (when one alone is), else its default mode. Each variable is walked once in a pass, and a
 * reason names a fixed number of steps.
 */
function resolver(model: FigmaVariables, collectionId: string, modeId: string) {
  const chosen = model.collectionsById.get(collectionId)!;
  const modeName = chosen.modes.find((m) => m.id === modeId)!.name.toLowerCase();
  /** The mode each collection's variables are read in, or why they can't be. */
  const modes = new Map<string, { mode: FigmaMode } | { reason: string }>();
  const modeOf = (v: Variable) => {
    const c = model.collectionsById.get(v.collectionId);
    if (!c) {
      // A collection the file doesn't hold: a variable with one value still has it.
      const keys = Object.keys(v.values);
      return keys.length === 1 ? { mode: { id: keys[0], name: keys[0] } } : { reason: 'its collection isn’t in the file' };
    }
    let m = modes.get(v.collectionId);
    if (!m) {
      if (c.extension) m = { reason: 'its collection extends another, which this import doesn’t read yet' };
      else if (c.id === collectionId) m = { mode: c.modes.find((x) => x.id === modeId)! };
      else {
        const same = c.modes.filter((x) => x.name.toLowerCase() === modeName);
        m = { mode: same.length === 1 ? same[0] : c.modes.find((x) => x.id === c.defaultModeId)! };
      }
      modes.set(v.collectionId, m);
    }
    return m;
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
          memo.set(p, {
            ok: false,
            reason: `It refers to itself in a loop: ${shown.join(' → ')}.`,
            leads: `which leads into a loop through ${named(model.variables.get(p)!.name)}`
          });
        });
        walk.length = seen;
        break;
      }
      const v = model.variables.get(cur)!;
      const mode = modeOf(v);
      if ('reason' in mode) {
        memo.set(cur, {
          ok: false,
          reason: `Its value can’t be read: ${mode.reason}.`,
          leads: `whose value can’t be read: ${mode.reason}`
        });
        break;
      }
      if (!Object.hasOwn(v.values, mode.mode.id)) {
        memo.set(cur, {
          ok: false,
          reason: `It has no value in the ${mode.mode.name} mode.`,
          leads: `which has no value in the ${mode.mode.name} mode`
        });
        break;
      }
      const raw = v.values[mode.mode.id];
      const target = aliasOf(raw);
      if (target === null) {
        memo.set(cur, { ok: true, value: raw, type: v.type });
        break;
      }
      if (!model.variables.has(target)) {
        memo.set(
          cur,
          isLibraryId(target)
            ? {
                ok: false,
                reason: 'It follows a variable from a Figma library that this export doesn’t include, so its value isn’t known.',
                leads: 'which follows a variable from a Figma library that this export doesn’t include'
              }
            : model.unreadable.has(target)
              ? {
                  ok: false,
                  reason: 'It follows a variable whose entry in the file this import can’t read.',
                  leads: 'which follows a variable whose entry in the file this import can’t read'
                }
              : {
                  ok: false,
                  reason: 'It follows a variable the file doesn’t have.',
                  leads: 'which follows a variable the file doesn’t have'
                }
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
      memo.set(
        p,
        next.ok ? next : { ok: false, reason: `It follows ${named(model.variables.get(cur)!.name)}, ${next.leads}.`, leads: next.leads }
      );
      cur = p;
    }
    return memo.get(start)!;
  };
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

const TYPE_WORDS: Record<string, string> = { COLOR: 'a color', FLOAT: 'a number', STRING: 'text', BOOLEAN: 'true or false' };
/** Scopes that put a number to spacing or a corner's size. */
const SIZE_SCOPES = new Set(['GAP', 'CORNER_RADIUS', 'WIDTH_HEIGHT']);
/** Steps of a name that say text is a font family. */
const FAMILY_STEPS = /^(family|families|font-family|font-families|fontfamily|typeface|typefaces)$/i;
const FONT_STEPS = /^(font|fonts|typography)$/i;

/** Whether a variable's scopes leave it free for any use: none listed, or all of them. */
const anyScope = (scopes: string[] | null) => !scopes || !scopes.length || scopes.includes('ALL_SCOPES');

/** A Figma color (`{ r, g, b, a }` from 0 to 1) as the DTCG import reads one. */
function colorValue(v: unknown): unknown {
  if (!isRecord(v) || ![v.r, v.g, v.b].every((c) => typeof c === 'number')) return null;
  return { colorSpace: 'srgb', components: [v.r, v.g, v.b], alpha: v.a === undefined ? 1 : v.a };
}

/** A variable of the collection, its value in the pass's mode, as the mapper takes it, or why it is left out. */
function entryOf(v: Variable, resolve: (id: string) => Resolved): ImportEntry | DtcgSkip {
  const path = v.name;
  const r = resolve(v.id);
  if (!r.ok) return { path, reason: r.reason };
  if (r.type !== v.type)
    return { path, reason: `It is ${TYPE_WORDS[v.type] ?? 'a variable'} but follows ${TYPE_WORDS[r.type] ?? 'another kind of variable'}.` };
  const segments = v.name
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);
  const base = { sourceId: v.id, path, segments, ...(v.description ? { description: v.description } : {}) };
  if (v.type === 'COLOR') {
    const value = colorValue(r.value);
    return value === null
      ? { path, reason: 'Its color isn’t one this import reads, such as a color made from another variable and an opacity.' }
      : { ...base, type: 'color', value };
  }
  if (v.type === 'FLOAT') {
    if (typeof r.value !== 'number') return { path, reason: 'Its value is not a number.' };
    const scopes = v.scopes;
    if (!anyScope(scopes) && !scopes!.some((s) => SIZE_SCOPES.has(s)))
      return { path, reason: 'Its scopes in Figma use it for something other than spacing or corners, which are the sizes imported.' };
    // Figma's sizes are pixels. Its scopes place it when neither the theme nor its name does: gaps, or corners.
    const gap = !!scopes?.includes('GAP');
    const corner = !!scopes?.includes('CORNER_RADIUS');
    return {
      ...base,
      type: 'dimension',
      value: { value: r.value, unit: 'px' },
      ...(gap !== corner ? { hint: gap ? 'space' : 'radius' } : {})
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
  let count = 0;
  for (const id of collection.variableIds) {
    const v = model.variables.get(id);
    // Deleted in Figma, it is kept only for what still uses it: an alias may lead to it, but it isn't imported.
    if (v?.deleted) continue;
    if (v && v.collectionId !== collection.id) continue;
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
        ? entryOf(v, resolve)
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
      'Only spacing and corner sizes are imported: put this variable in a group named spacing or radius, or give it the Gap or Corner radius scope in Figma.'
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
    const e = entryOf(v, resolveDark);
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
