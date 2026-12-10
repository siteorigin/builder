/**
 * Saved styles (#5312): a project's Site styles captured for the personal library, and laid over another project's in
 * one step (`token.applyPreset`), which the editor previews with the same function before it applies it.
 *
 * Applying is an overlay. Each theme style the saved style changed takes its value where the site's theme has that
 * style, of the same kind; one it lacks is left out and said. The author's own styles are added, or found already there:
 * one with the same ID and the same value is the same style, and one whose ID the site already gives to a different
 * style comes in under a new ID (`-2`), every link to it in the saved style pointed there, so nothing the site already
 * uses changes. A dark palette, motion style, font loading and element defaults are applied when the saved style has them.
 *
 * Every entry goes through the very checks a single change does (engine/apply-site.ts), one at a time, and an entry they
 * refuse (a font this project lacks, a link that would loop) is undone and left out with their reason. One refused only
 * because of the order of the entries (a link that loops until a later dark colour breaks the loop) is tried again once
 * the others are in, until a round lets no more in. The whole is one operation, so one Undo takes it all back.
 */
import type { ElementDefault, ElementDefaultTag, ProjectState, TokenDef, TokenGroup, TokenValue, TokensDoc } from '@shared/types';
import { ELEMENT_DEFAULT_TAGS } from '@shared/types';
import { ELEMENT_DEFAULT_LABELS, elementDefaults as readElementDefaults } from '@shared/element-defaults';
import type { PresetStyles } from '@shared/style-preset';
import { TEXT_VAR_SUFFIXES, tokenVar, tokenVarNames } from '@shared/styles';
import { hasDarkPalette, colorSchemeMode } from '@shared/color-scheme';
import { sameValue } from '@shared/same';
import { getTheme } from '@catalogue/index';
import { resolveFontStack } from '@catalogue/fonts';
import { effectiveTokens } from './effective-tokens';
import { declaredTokens, tokenLoopIn } from './tokens';
import { EngineError } from './tree';
import {
  assertNoTokenCycles,
  madeDarkPalette,
  tokenSet,
  tokenSetColorScheme,
  tokenSetDark,
  tokenSetElementDefault,
  tokenSetFontDisplay,
  tokenSetMotion
} from './apply-site';

/** The most of the author's own styles a project has (see tokenCreate). */
const MAX_CUSTOM = 200;

/** A style whose value the saved style changes, as it shows before and after. Values are followed through links. */
export interface PresetChange {
  id: string;
  label: string;
  group: TokenGroup;
  scheme: 'light' | 'dark';
  before: TokenValue | null;
  after: TokenValue | null;
}
/** One of the author's own styles the saved style adds. `savedAs`: the ID it had, when it comes in under another. */
export interface PresetAdded {
  id: string;
  label: string;
  group: TokenGroup;
  value: TokenValue | null;
  savedAs?: string;
}
/** An entry of the saved style left out, and why. */
export interface PresetSkip {
  id: string;
  label: string;
  scheme?: 'dark';
  reason: string;
}
/** A site-wide choice the saved style changes. */
export type PresetSetting =
  | { kind: 'colorScheme'; before: TokensDoc['colorSchemeMode']; after: TokensDoc['colorSchemeMode'] }
  | { kind: 'motion'; before: TokensDoc['motion']; after: TokensDoc['motion'] }
  | { kind: 'fontDisplay'; family: string; before: string; after: string }
  | { kind: 'elementDefault'; tag: ElementDefaultTag; before?: ElementDefault; after?: ElementDefault };

/** What applying a saved style does (or did) to a site's styles. */
export interface PresetPlan {
  changes: PresetChange[];
  added: PresetAdded[];
  /** The author's own styles the site already has, as the saved style has them. */
  reused: Array<{ id: string; label: string }>;
  skipped: PresetSkip[];
  settings: PresetSetting[];
  /** Whether the site's styles are any different. */
  changed: boolean;
}

const isLink = (v: unknown): v is { token: string } =>
  !!v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { token?: unknown }).token === 'string';

/** A variable read in CSS text, with or without a fallback, in any case of `var`: its name is the second group. */
const VAR_RE = /(var\(\s*)(--[A-Za-z0-9_-]+)(?=\s*[,)])/gi;

/** The styles a value links to by ID or names by variable (as `varIds` maps them), in order. */
function refsOf(v: unknown, varIds: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  const scan = (x: unknown) => {
    if (typeof x === 'string') {
      for (const m of x.matchAll(VAR_RE)) {
        const id = varIds.get(m[2]);
        if (id) out.push(id);
      }
    } else if (isLink(x)) out.push(x.token);
    else if (x && typeof x === 'object') for (const y of Object.values(x)) scan(y);
  };
  scan(v);
  return out;
}

/** Every variable a style writes, mapped to its ID: a text style writes one per metric and none of its own (tokenVarNames). */
function varsOf(tokens: ReadonlyArray<Pick<TokenDef, 'id' | 'group'>>): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of tokens) for (const name of tokenVarNames([t])) out.set(name, t.id);
  return out;
}

/** `v` with every link and variable of a style `ids` moves pointed at its new ID. */
function remapValue<T>(v: T, ids: ReadonlyMap<string, string>, groups: ReadonlyMap<string, TokenGroup>): T {
  const vars = new Map<string, string>();
  for (const [from, to] of ids) {
    if (from === to) continue;
    if (groups.get(from) === 'text') for (const k of TEXT_VAR_SUFFIXES) vars.set(`${tokenVar(from)}-${k}`, `${tokenVar(to)}-${k}`);
    else vars.set(tokenVar(from), tokenVar(to));
  }
  const walk = (x: unknown): unknown => {
    if (typeof x === 'string')
      return vars.size
        ? x.replace(VAR_RE, (whole, open: string, name: string) => (vars.has(name) ? `${open}${vars.get(name)}` : whole))
        : x;
    if (isLink(x) && Object.keys(x).length === 1) return { token: ids.get(x.token) ?? x.token };
    if (x && typeof x === 'object' && !Array.isArray(x)) return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y)]));
    return x;
  };
  return walk(v) as T;
}

/**
 * The saved style's own styles in an order where each comes after the ones it links to, in its light value or the dark
 * one `dark` gives it (a loop keeps its order).
 */
function linkOrder(custom: readonly TokenDef[], dark: Readonly<Record<string, unknown>> = {}): TokenDef[] {
  const byId = new Map(custom.map((t) => [t.id, t]));
  const vars = varsOf(custom);
  const out: TokenDef[] = [];
  const seen = new Set<string>();
  const visit = (t: TokenDef) => {
    if (seen.has(t.id)) return;
    seen.add(t.id);
    for (const ref of refsOf([t.value, Object.hasOwn(dark, t.id) ? dark[t.id] : null], vars)) {
      const dep = byId.get(ref);
      if (dep && ref !== t.id) visit(dep);
    }
    out.push(t);
  };
  for (const t of custom) visit(t);
  return out;
}

/**
 * `v` as setting it in `state` keeps it: a font named as the project spells it (resolveFontStack), so a style brought in
 * again, from a tokens file that names a font plainly (#5371), is found to be the one already here.
 */
function asKept(state: ProjectState, group: TokenGroup, v: TokenValue): TokenValue {
  const font = (x: string) => {
    const r = resolveFontStack(state, x);
    return 'stack' in r ? r.stack : x;
  };
  if (group === 'font' && typeof v === 'string') return font(v);
  if (group === 'text' && v && typeof v === 'object' && !isLink(v) && typeof v.family === 'string' && v.family !== 'inherit')
    return { ...v, family: font(v.family) };
  return v;
}

/**
 * Whether the site's `mine` is the value `v` would be kept as: the same as given, or as setting it here spells it. Only
 * the incoming value is respelled: two stacks the project would spell alike are still two styles.
 */
const sameKept = (state: ProjectState, group: TokenGroup, mine: TokenValue, v: TokenValue) =>
  sameValue(mine, v) || sameValue(mine, asKept(state, group, v));

/**
 * Where each of the saved style's own styles goes in `state`: its own ID while that is free, or the ID of a style there
 * already of the same kind and value, dark colour included when the saved style gives one (the same style, from an
 * earlier apply), or the next free `-N` of it. A free ID also writes a variable no style of the site writes. The label
 * gets a number when the site has another style by it.
 */
function placeCustom(state: ProjectState, styles: PresetStyles) {
  const declared = declaredTokens(state);
  const taken = new Set(declared.map((t) => t.id));
  const takenVars = new Set(varsOf(declared).keys());
  const labels = new Set(state.tokens.custom.map((t) => t.label.trim().toLowerCase()));
  const groups = new Map(styles.custom.map((t) => [t.id, t.group]));
  const ids = new Map<string, string>();
  const reused = new Set<string>();
  const label = new Map<string, string>();
  const claimed = new Set<string>();
  const darks = styles.colorSchemeMode ? (styles.darkOverrides ?? {}) : {};
  const ownVars = varsOf(styles.custom);
  const darkOf = (t: TokenDef) => (Object.hasOwn(darks, t.id) ? darks[t.id] : undefined);
  /** The saved style's own styles `t` reads, light or dark, besides itself. */
  const reads = (t: TokenDef) => refsOf([t.value, darkOf(t)], ownVars).filter((r) => r !== t.id && groups.has(r));
  // One reading, in either palette, a theme style this theme lacks or has as another kind is left out, never placed: a
  // copy would take links from the site's own, and a style here under its ID would be another style.
  const theme = getTheme(state.site.themeId);
  const themeById = new Map(theme.tokens.map((x) => [x.id, x]));
  const savedVars = varsOf([...styles.custom, ...Object.entries(styles.themeTokens).map(([id, x]) => ({ id, group: x.group }))]);
  const misfit = (t: TokenDef): string | null => {
    for (const r of refsOf([t.value, darkOf(t)], savedVars)) {
      if (groups.has(r)) continue;
      const mine = themeById.get(r);
      const name = mine?.label ?? styles.themeTokens[r]?.label ?? r;
      if (!mine) return `It uses "${name}", which ${theme.name} doesn't have.`;
      if (styles.themeTokens[r] && styles.themeTokens[r].group !== mine.group)
        return `It uses "${name}", which is a different kind of style in ${theme.name}.`;
    }
    return null;
  };
  const unfit = new Map<string, string>();
  for (const t of styles.custom) {
    const why = misfit(t);
    if (why) unfit.set(t.id, why);
  }
  /** `t` is the site's style `cand` already, with the saved style's own placed as `map` says. */
  const same = (t: TokenDef, cand: string, map: ReadonlyMap<string, string>) => {
    const mine = state.tokens.custom.find((c) => c.id === cand);
    if (!mine || mine.group !== t.group || unfit.has(t.id)) return false;
    // Compared as it would be written there: what it reads of itself is read from `cand`.
    const here = new Map(map).set(t.id, cand);
    const raw = darkOf(t);
    // Its dark colour counts too: writing another over the site's own would change every dark use of it.
    const theirs =
      state.tokens.darkOverrides && Object.hasOwn(state.tokens.darkOverrides, cand) ? state.tokens.darkOverrides[cand] : undefined;
    return (
      sameKept(state, t.group, mine.value, remapValue(t.value, here, groups)) &&
      (raw === undefined || sameValue(theirs, remapValue(raw, here, groups)))
    );
  };
  // The site has them already, under the same IDs (an earlier apply): those that are the same as they are, reading only
  // others that are, stay. This holds for styles that read each other in a loop too.
  const kept = new Set(styles.custom.filter((t) => same(t, t.id, new Map())).map((t) => t.id));
  for (let dropped = true; dropped;) {
    dropped = false;
    for (const t of styles.custom) if (kept.has(t.id) && reads(t).some((r) => !kept.has(r))) dropped = kept.delete(t.id);
  }
  for (const id of kept) {
    ids.set(id, id);
    reused.add(id);
    claimed.add(id);
  }
  for (const t of linkOrder(styles.custom, darks)) {
    if (kept.has(t.id) || unfit.has(t.id)) continue;
    // One that reads another of the saved style's own with no place yet (a loop) can't be shown to be the same.
    const open = reads(t).some((r) => !ids.has(r));
    for (let i = 1; i < 1000; i++) {
      const cand = i === 1 ? t.id : `${t.id}-${i}`;
      if (claimed.has(cand)) continue;
      if (state.tokens.custom.some((c) => c.id === cand)) {
        if (!open && same(t, cand, ids)) {
          ids.set(t.id, cand);
          reused.add(t.id);
          claimed.add(cand);
          break;
        }
        continue;
      }
      const writes = [...varsOf([{ id: cand, group: t.group }]).keys()];
      if (taken.has(cand) || writes.some((v) => takenVars.has(v))) continue;
      ids.set(t.id, cand);
      claimed.add(cand);
      for (const v of writes) takenVars.add(v);
      let name = t.label.trim();
      for (let n = 2; labels.has(name.toLowerCase()); n++) name = `${t.label.trim().slice(0, 55)} ${n}`;
      labels.add(name.toLowerCase());
      label.set(t.id, name);
      break;
    }
  }
  return { ids, reused, label, groups, unfit };
}

/** Each style's value in `state`, links followed (a text style's font too), for showing what a change does. */
function resolvedValues(state: ProjectState, scheme: 'light' | 'dark'): Map<string, { def: TokenDef; value: TokenValue | null }> {
  const tokens = effectiveTokens(state, scheme);
  const byId = new Map(tokens.map((t) => [t.id, t]));
  const follow = (v: TokenValue | undefined): TokenValue | null => {
    const seen = new Set<string>();
    while (isLink(v)) {
      if (seen.has(v.token)) return null;
      seen.add(v.token);
      v = byId.get(v.token)?.value;
    }
    return v ?? null;
  };
  const out = new Map<string, { def: TokenDef; value: TokenValue | null }>();
  for (const t of tokens) {
    let value = follow(t.value);
    if (value && typeof value === 'object' && !isLink(value) && isLink(value.family))
      value = { ...value, family: follow(value.family) as string };
    out.set(t.id, { def: t, value });
  }
  return out;
}

/** The most rounds refused entries are tried again in (see applyStylePreset). */
const SETTLE_ROUNDS = 8;

/** The most links still refused that the joint pass tries together (see applyStylePreset). */
const JOINT_MAX = 24;

function refuse(message: string): never {
  throw new EngineError('INVALID_ARGUMENT', message);
}

interface Entry {
  key: string;
  id: string;
  /** The style it writes in this project (the ID a style of the author's own goes under). */
  writes?: string;
  label: string;
  scheme?: 'dark';
  run: () => void;
  /**
   * For a link: put it in place with only the checks of what it names, so `run` checks the rest against the others put
   * in beside it (the joint pass): two links each refused alone for a loop the other breaks go in together.
   */
  loose?: () => void;
}

/** A text style's value whole: what it leaves out (no casing, no features) is cleared, not kept from the site's. */
const wholeText = (v: TokenValue): TokenValue =>
  v && typeof v === 'object' && !isLink(v) ? ({ transform: undefined, features: undefined, variations: undefined, ...v } as TokenValue) : v;

/**
 * Lay saved styles over `state`'s, in place (see the module's comment), and say what changed. The caller's batch is
 * what makes it one step: an error that is not a refusal of one entry is thrown on.
 */
export function applyStylePreset(state: ProjectState, styles: PresetStyles): PresetPlan {
  const beforeTokens = structuredClone(state.tokens);
  const beforeLight = resolvedValues(state, 'light');
  const beforeDark = hasDarkPalette(state.tokens) ? resolvedValues(state, 'dark') : null;
  const theme = getTheme(state.site.themeId);
  const themeTokens = new Map(theme.tokens.map((t) => [t.id, t]));
  const { ids, reused, label: newLabel, groups, unfit } = placeCustom(state, styles);
  const remap = <T>(v: T): T => remapValue(v, ids, groups);
  const ownIds = new Set(styles.custom.map((t) => t.id));
  const ownLabel = new Map(styles.custom.map((t) => [t.id, t.label]));
  // The variables of the styles the saved style names, as the project it came from wrote them.
  const savedVars = varsOf([...styles.custom, ...Object.entries(styles.themeTokens).map(([id, t]) => ({ id, group: t.group }))]);
  const skipped: PresetSkip[] = [];
  const literalFirst = <T extends { link: boolean }>(xs: T[]) => [...xs.filter((x) => !x.link), ...xs.filter((x) => x.link)];

  /**
   * Every style `raw` (a value as saved) links to or reads is here, of the kind it had: one of the saved style's own
   * that is in by now, or a theme style this theme has of the same kind. CSS text reading one is checked here, since
   * the value checks see only its syntax.
   */
  const checkRefs = (raw: unknown, self?: string) => {
    for (const ref of refsOf(raw, savedVars)) {
      if (ref === self) continue;
      if (ownIds.has(ref)) {
        const to = ids.get(ref);
        if (!to || !state.tokens.custom.some((t) => t.id === to)) refuse(`It uses "${ownLabel.get(ref) ?? ref}", which was left out.`);
        continue;
      }
      const saved = styles.themeTokens[ref];
      const mine = themeTokens.get(ref);
      const name = mine?.label ?? saved?.label ?? ref;
      if (!mine) refuse(`It uses "${name}", which ${theme.name} doesn't have.`);
      if (saved && saved.group !== mine.group) refuse(`It uses "${name}", which is a different kind of style in ${theme.name}.`);
    }
  };

  // Phase one: the author's own styles, each after the ones it links to, and the theme's light styles this theme has
  // too, of the same kind: values first, then links.
  const light: Entry[] = [];
  for (const t of linkOrder(styles.custom)) {
    if (reused.has(t.id)) continue;
    const id = ids.get(t.id);
    if (!id) {
      skipped.push({ id: t.id, label: t.label, reason: unfit.get(t.id) ?? `No ID is free for "${t.label}" in this project.` });
      continue;
    }
    const value = remap(t.value);
    light.push({
      key: `custom:${t.id}`,
      id: t.id,
      label: t.label,
      run: () => {
        checkRefs(t.value, t.id);
        if (state.tokens.custom.length >= MAX_CUSTOM) refuse(`A project can have at most ${MAX_CUSTOM} of your own site styles.`);
        state.tokens.custom.push({
          id,
          label: newLabel.get(t.id) ?? t.label,
          group: t.group,
          value,
          ...(t.description ? { description: t.description } : {})
        });
        tokenSet(state, { type: 'token.set', tokenId: id, value });
      }
    });
  }
  const overrides = Object.entries(styles.overrides).map(([id, v]) => ({ id, raw: v, value: remap(v), link: isLink(v) }));
  for (const { id, raw, value, link } of literalFirst(overrides)) {
    const saved = styles.themeTokens[id];
    const mine = themeTokens.get(id);
    const label = mine?.label ?? saved?.label ?? id;
    if (!mine) {
      skipped.push({ id, label, reason: `${theme.name} has no "${label}" style.` });
      continue;
    }
    if (saved && saved.group !== mine.group) {
      skipped.push({ id, label, reason: `"${label}" is a different kind of style in ${theme.name}.` });
      continue;
    }
    if (Object.hasOwn(state.tokens.overrides, id) && sameValue(state.tokens.overrides[id], value)) continue;
    light.push({
      key: `light:${id}`,
      id,
      writes: id,
      label,
      run: () => {
        checkRefs(raw);
        tokenSet(state, { type: 'token.set', tokenId: id, value: wholeText(value) });
      },
      ...(link
        ? {
            loose: () => {
              checkRefs(raw);
              state.tokens.overrides[id] = value;
            }
          }
        : {})
    });
  }

  // Phase two: a dark palette for visitors, made from the light colours as phase one leaves them.
  const mode = styles.colorSchemeMode;
  const scheme: Entry | null =
    mode && colorSchemeMode(state.tokens) !== mode
      ? {
          key: 'scheme',
          id: 'colorScheme',
          label: 'Dark palette',
          run: () => void tokenSetColorScheme(state, { type: 'token.setColorScheme', mode })
        }
      : null;

  // Phase three: the dark colours, the motion style and font loading.
  const rest: Entry[] = [];
  const darkIds = new Map<string, string>();
  if (mode) {
    const dark = Object.entries(styles.darkOverrides ?? {}).map(([id, v]) => ({
      from: id,
      id: ids.get(id) ?? id,
      raw: v,
      value: remap(v),
      link: isLink(v)
    }));
    for (const { from, id, raw, value, link } of literalFirst(dark)) {
      const custom = styles.custom.find((t) => t.id === from);
      const label = custom?.label ?? themeTokens.get(id)?.label ?? styles.themeTokens[from]?.label ?? from;
      const group = custom ? custom.group : themeTokens.get(id)?.group;
      if (!custom && !group) {
        skipped.push({ id: from, label, scheme: 'dark', reason: `${theme.name} has no "${label}" color.` });
        continue;
      }
      if (group !== 'color') {
        skipped.push({ id: from, label, scheme: 'dark', reason: `"${label}" is not a color in ${theme.name}.` });
        continue;
      }
      // One of the author's own left out has no place here: its ID may be another style of the site's.
      if (custom && !ids.has(from)) {
        skipped.push({ id: from, label, scheme: 'dark', reason: `"${label}" was left out.` });
        continue;
      }
      const has = state.tokens.darkOverrides && Object.hasOwn(state.tokens.darkOverrides, id);
      if (has && hasDarkPalette(state.tokens) && sameValue(state.tokens.darkOverrides![id], value)) continue;
      darkIds.set(`dark:${from}`, id);
      const own = () => {
        checkRefs(raw);
        if (custom && !state.tokens.custom.some((t) => t.id === id)) refuse(`"${label}" was left out.`);
      };
      rest.push({
        key: `dark:${from}`,
        id: from,
        writes: id,
        label,
        scheme: 'dark',
        run: () => {
          own();
          tokenSetDark(state, { type: 'token.set', tokenId: id, value, scheme: 'dark' });
        },
        ...(link
          ? {
              loose: () => {
                own();
                (state.tokens.darkOverrides ??= {})[id] = value;
              }
            }
          : {})
      });
    }
  }
  const motion = styles.motion;
  if (motion)
    rest.push({ key: 'motion', id: 'motion', label: 'Motion', run: () => void tokenSetMotion(state, { type: 'token.setMotion', motion }) });
  for (const [family, display] of Object.entries(styles.fontDisplay ?? {}))
    rest.push({
      key: `font:${family}`,
      id: family,
      label: family,
      run: () => void tokenSetFontDisplay(state, { type: 'token.setFontDisplay', family, display })
    });
  // The element defaults, laid over the site's field by field, each link pointed where the author's own styles came in.
  for (const [tag, row] of Object.entries(styles.elementDefaults ?? {}) as Array<[ElementDefaultTag, ElementDefault]>)
    rest.push({
      key: `element:${tag}`,
      id: tag,
      label: ELEMENT_DEFAULT_LABELS[tag],
      run: () => {
        // A style it links to that did not come in, or that this theme lacks, is said, never swapped for another the
        // site has under the same ID.
        checkRefs(row);
        tokenSetElementDefault(state, { type: 'token.setElementDefault', tag, patch: remap(structuredClone(row)) });
      }
    });

  // Each entry on its own, undone when refused; the refused tried again while a round lets any in.
  const refusal = new Map<string, string>();
  const landed = new Set<string>();
  const attempt = (fn: () => void): string | null => {
    const before = structuredClone(state.tokens);
    try {
      fn();
      return null;
    } catch (err) {
      if (!(err instanceof EngineError)) throw err;
      state.tokens = before;
      return err.message;
    }
  };
  // A round goes the other way from the last, so a chain of links lets most in at once whichever way it was saved;
  // and there are only so many rounds, so a review stays quick whatever the saved style holds.
  const settle = (entries: Entry[]): Entry[] => {
    let pending = entries;
    for (let round = 0; round < SETTLE_ROUNDS; round++) {
      const back = round % 2 === 1;
      const refused: Entry[] = [];
      for (const e of back ? [...pending].reverse() : pending) {
        const why = attempt(e.run);
        if (why === null) {
          landed.add(e.key);
          refusal.delete(e.key);
        } else {
          refusal.set(e.key, why);
          refused.push(e);
        }
      }
      if (back) refused.reverse();
      if (!refused.length || refused.length === pending.length) return refused;
      pending = refused;
    }
    return pending;
  };
  let pending = settle(light);
  const early = new Set(landed);
  // The palette as this apply made it, when it made one (tokenSetColorScheme keeps one the site had).
  const made = scheme && (!beforeTokens.darkOverrides || beforeTokens.darkPending) ? settle([scheme]) : null;
  if (scheme && !made) pending.push(...settle([scheme]));
  else if (made) pending.push(...made);
  const madeAt = made && landed.has('scheme') ? structuredClone(state.tokens.darkOverrides ?? {}) : null;
  pending = settle([...pending, ...rest]);
  // Links still refused may go in together: each put in place beside the others and checked there by its own setter.
  // One naming a style this project doesn't have of its kind never joins. One its setter refuses beside the others is
  // dropped; when every one is refused, the last of those on the loop the whole makes is. The rest are tried again, so
  // each round drops one or more, and it ends.
  const together = (group: Entry[]) => {
    const failed = new Set<Entry>();
    let loop: string[] = [];
    const why = attempt(() => {
      for (const e of group) if (attempt(e.loose!) !== null) failed.add(e);
      for (const e of group) if (!failed.has(e) && attempt(e.run) !== null) failed.add(e);
      if (failed.size) {
        loop = (tokenLoopIn(state, 'light') ?? tokenLoopIn(state, 'dark'))?.loop ?? [];
        refuse('Not all of them fit together.');
      }
    });
    return why === null ? null : { failed, loop };
  };
  // Each round tries the whole group, so a large one is left as refused: the review runs as the author picks.
  let links = pending.filter((e) => e.loose);
  if (links.length > JOINT_MAX) links = [];
  while (links.length > 1) {
    const out = together(links);
    if (!out) {
      const went = links;
      for (const e of went) landed.add(e.key);
      pending = pending.filter((e) => !went.includes(e));
      break;
    }
    const last = [...links].reverse().find((e) => out.loop.includes(e.writes!));
    const drop = out.failed.size < links.length ? out.failed : new Set(last ? [last] : []);
    if (!drop.size) break;
    links = links.filter((e) => !drop.has(e));
  }
  // A light colour that went in after the palette was made: the made dark colours are made again from the light ones as
  // they now are, all but those the saved style gave or the site had staged.
  if (madeAt && light.some((e) => landed.has(e.key) && !early.has(e.key))) {
    const keep = new Set([
      ...[...darkIds].filter(([key]) => landed.has(key)).map(([, id]) => id),
      ...(beforeTokens.darkPending ? Object.keys(beforeTokens.darkOverrides ?? {}) : [])
    ]);
    const fresh = madeDarkPalette(state);
    // Each on its own, kept as made when remaking it would loop; the refused tried again while a round lets any in,
    // since one remade can break the loop another would make.
    let todo = [...new Set([...Object.keys(madeAt), ...Object.keys(fresh)])].filter((id) => !keep.has(id));
    for (let round = 0; round < SETTLE_ROUNDS; round++) {
      const left = todo.filter(
        (id) =>
          attempt(() => {
            const dark = (state.tokens.darkOverrides ??= {});
            // Only a made one still as it was made, or one the palette makes now that nothing else set.
            if (Object.hasOwn(madeAt, id) ? !sameValue(dark[id], madeAt[id]) : Object.hasOwn(dark, id)) return;
            if (Object.hasOwn(fresh, id)) dark[id] = fresh[id];
            else delete dark[id];
            assertNoTokenCycles(state);
          }) !== null
      );
      if (!left.length || left.length === todo.length) break;
      todo = left;
    }
  }
  for (const e of pending)
    skipped.push({ id: e.id, label: e.label, ...(e.scheme ? { scheme: e.scheme } : {}), reason: refusal.get(e.key)! });

  // What changed, as the author sees it.
  const afterLight = resolvedValues(state, 'light');
  const changes: PresetChange[] = [];
  const added: PresetAdded[] = [];
  const addedIds = new Set<string>();
  for (const t of styles.custom) {
    const id = ids.get(t.id);
    if (!id || reused.has(t.id) || !afterLight.has(id) || beforeLight.has(id)) continue;
    addedIds.add(id);
    added.push({
      id,
      label: afterLight.get(id)!.def.label,
      group: t.group,
      value: afterLight.get(id)!.value,
      ...(id !== t.id ? { savedAs: t.id } : {})
    });
  }
  for (const [id, after] of afterLight) {
    const before = beforeLight.get(id);
    if (!before || sameValue(before.value, after.value)) continue;
    changes.push({ id, label: after.def.label, group: after.def.group, scheme: 'light', before: before.value, after: after.value });
  }
  if (hasDarkPalette(state.tokens)) {
    const afterDark = resolvedValues(state, 'dark');
    // The dark colours the saved style gave that went in.
    const given = new Set([...darkIds].filter(([key]) => landed.has(key)).map(([, id]) => id));
    for (const [id, after] of afterDark) {
      if (after.def.group !== 'color') continue;
      const before = addedIds.has(id) ? undefined : beforeDark?.get(id);
      // A palette new to the site, or a style new to it, shows the dark colours the saved style gives it; the rest are
      // made from the light ones.
      if (!beforeDark || addedIds.has(id)) {
        if (!given.has(id)) continue;
      } else if (!before || sameValue(before.value, after.value)) continue;
      changes.push({ id, label: after.def.label, group: 'color', scheme: 'dark', before: before?.value ?? null, after: after.value });
    }
  }
  const settings: PresetSetting[] = [];
  if (colorSchemeMode(beforeTokens) !== colorSchemeMode(state.tokens))
    settings.push({ kind: 'colorScheme', before: beforeTokens.colorSchemeMode, after: state.tokens.colorSchemeMode });
  if (!sameValue(beforeTokens.motion, state.tokens.motion))
    settings.push({ kind: 'motion', before: beforeTokens.motion, after: state.tokens.motion });
  const fonts = new Set([...Object.keys(beforeTokens.fontDisplay ?? {}), ...Object.keys(state.tokens.fontDisplay ?? {})]);
  for (const family of fonts) {
    const before = beforeTokens.fontDisplay?.[family] ?? 'swap';
    const after = state.tokens.fontDisplay?.[family] ?? 'swap';
    if (before !== after) settings.push({ kind: 'fontDisplay', family, before, after });
  }
  for (const tag of ELEMENT_DEFAULT_TAGS) {
    const before = beforeTokens.elementDefaults?.[tag];
    const after = state.tokens.elementDefaults?.[tag];
    if (!sameValue(before, after)) settings.push({ kind: 'elementDefault', tag, before, after });
  }
  return {
    changes,
    added,
    reused: styles.custom.filter((t) => reused.has(t.id)).map((t) => ({ id: ids.get(t.id)!, label: t.label })),
    skipped,
    settings,
    changed: !sameValue(beforeTokens, state.tokens)
  };
}

/** What applying saved styles to `state` would do, worked out on a copy of its styles: `state` is left as it is. */
export function previewStylePreset(state: ProjectState, styles: PresetStyles): PresetPlan {
  const work = { ...state, tokens: structuredClone(state.tokens) } as ProjectState;
  return applyStylePreset(work, styles);
}

/** A site's styles as a saved style keeps them (see shared/style-preset.ts). */
export function captureStylePreset(state: ProjectState): PresetStyles {
  const theme = getTheme(state.site.themeId).tokens;
  const byId = new Map(theme.map((t) => [t.id, t]));
  const t = state.tokens;
  const overrides: Record<string, TokenValue> = {};
  for (const [id, v] of Object.entries(t.overrides)) if (byId.has(id)) overrides[id] = structuredClone(v);
  const out: PresetStyles = { overrides, themeTokens: {}, custom: structuredClone(t.custom) };
  if (hasDarkPalette(t) && t.darkOverrides) {
    const custom = new Set(t.custom.filter((c) => c.group === 'color').map((c) => c.id));
    const dark: NonNullable<PresetStyles['darkOverrides']> = {};
    for (const [id, v] of Object.entries(t.darkOverrides))
      if (byId.get(id)?.group === 'color' || custom.has(id)) dark[id] = structuredClone(v);
    out.colorSchemeMode = colorSchemeMode(t) as 'system' | 'toggle';
    out.darkOverrides = dark;
  }
  // The kind and name of every theme style it sets or uses, by link or by variable, so a site on another theme can tell
  // whether it has the same style.
  const themeVars = varsOf(theme);
  const named = new Set([...Object.keys(overrides), ...Object.keys(out.darkOverrides ?? {})]);
  // As the site draws them: a field a hand edit spoiled, or a link to a style the site lacks, is left out.
  const drawn = readElementDefaults(t, effectiveTokens(state));
  const elementDefaults = Object.keys(drawn).length ? structuredClone(drawn) : undefined;
  const elementLinks = Object.values(elementDefaults ?? {}).flatMap((row) => [row?.textStyle, row?.color].filter((x) => !!x));
  for (const v of [
    ...Object.values(overrides),
    ...Object.values(out.darkOverrides ?? {}),
    ...out.custom.map((c) => c.value),
    ...elementLinks
  ])
    for (const ref of refsOf(v, themeVars)) named.add(ref);
  for (const id of named) {
    const def = byId.get(id);
    if (def) out.themeTokens[id] = { group: def.group, label: def.label };
  }
  if (t.motion) out.motion = structuredClone(t.motion);
  if (t.fontDisplay && Object.keys(t.fontDisplay).length) out.fontDisplay = structuredClone(t.fontDisplay);
  if (elementDefaults) out.elementDefaults = elementDefaults;
  return out;
}
