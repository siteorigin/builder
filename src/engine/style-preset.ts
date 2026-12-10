/**
 * Saved styles (#5312): a project's Site styles captured for the personal library, and laid over another project's in
 * one step (`token.applyPreset`), which the editor previews with the same function before it applies it.
 *
 * Applying is an overlay. Each theme style the saved style changed takes its value where the site's theme has that
 * style, of the same kind; one it lacks is left out and said. The author's own styles are added, or found already there:
 * one with the same ID and the same value is the same style, and one whose ID the site already gives to a different
 * style comes in under a new ID (`-2`), every link to it in the saved style pointed there, so nothing the site already
 * uses changes. A dark palette, motion style and font loading are applied when the saved style has them.
 *
 * Every entry goes through the very checks a single change does (engine/apply-site.ts), one at a time, and an entry they
 * refuse (a font this project lacks, a link that would loop) is undone and left out with their reason. One refused only
 * because of the order of the entries (a link that loops until a later dark colour breaks the loop) is tried again once
 * the others are in, until a round lets no more in. The whole is one operation, so one Undo takes it all back.
 */
import type { ProjectState, TokenDef, TokenGroup, TokenValue, TokensDoc } from '@shared/types';
import type { PresetStyles } from '@shared/style-preset';
import { TEXT_VAR_SUFFIXES, tokenVar } from '@shared/styles';
import { hasDarkPalette, colorSchemeMode } from '@shared/color-scheme';
import { sameValue } from '@shared/same';
import { getTheme } from '@catalogue/index';
import { effectiveTokens } from './effective-tokens';
import { declaredTokens } from './tokens';
import { EngineError } from './tree';
import { tokenSet, tokenSetColorScheme, tokenSetDark, tokenSetFontDisplay, tokenSetMotion } from './apply-site';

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
  | { kind: 'fontDisplay'; family: string; before: string; after: string };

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

/** The styles a value links to by ID or names by variable, as IDs of `ids`. */
function refsOf(v: unknown, varIds: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  const scan = (x: unknown) => {
    if (typeof x === 'string') {
      for (const m of x.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)\s*\)/g)) {
        const id = varIds.get(m[1]);
        if (id) out.push(id);
      }
    } else if (isLink(x)) out.push(x.token);
    else if (x && typeof x === 'object') for (const y of Object.values(x)) scan(y);
  };
  scan(v);
  return out;
}

/** Every variable a style writes, mapped to its ID: a text style writes one per metric. */
function varsOf(tokens: ReadonlyArray<Pick<TokenDef, 'id' | 'group'>>): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of tokens) {
    const name = tokenVar(t.id);
    out.set(name, t.id);
    if (t.group === 'text') for (const k of TEXT_VAR_SUFFIXES) out.set(`${name}-${k}`, t.id);
  }
  return out;
}

/** `v` with every link and variable of a style `ids` moves pointed at its new ID. */
function remapValue<T>(v: T, ids: ReadonlyMap<string, string>, groups: ReadonlyMap<string, TokenGroup>): T {
  const vars = new Map<string, string>();
  for (const [from, to] of ids) {
    if (from === to) continue;
    vars.set(tokenVar(from), tokenVar(to));
    if (groups.get(from) === 'text') for (const k of TEXT_VAR_SUFFIXES) vars.set(`${tokenVar(from)}-${k}`, `${tokenVar(to)}-${k}`);
  }
  const walk = (x: unknown): unknown => {
    if (typeof x === 'string')
      return vars.size
        ? x.replace(/var\(\s*(--[A-Za-z0-9_-]+)\s*\)/g, (whole, name: string) => (vars.has(name) ? `var(${vars.get(name)})` : whole))
        : x;
    if (isLink(x) && Object.keys(x).length === 1) return { token: ids.get(x.token) ?? x.token };
    if (x && typeof x === 'object' && !Array.isArray(x)) return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y)]));
    return x;
  };
  return walk(v) as T;
}

/** The saved style's own styles in an order where each comes after the ones it links to (a loop keeps its order). */
function linkOrder(custom: readonly TokenDef[]): TokenDef[] {
  const byId = new Map(custom.map((t) => [t.id, t]));
  const vars = varsOf(custom);
  const out: TokenDef[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (t: TokenDef) => {
    if (state.has(t.id)) return;
    state.set(t.id, 'visiting');
    for (const ref of refsOf(t.value, vars)) {
      const dep = byId.get(ref);
      if (dep && ref !== t.id) visit(dep);
    }
    state.set(t.id, 'done');
    out.push(t);
  };
  for (const t of custom) visit(t);
  return out;
}

/**
 * Where each of the saved style's own styles goes in `state`: its own ID while that is free, or the ID of a style there
 * already with the same kind and value (the same style, from an earlier apply), or the next free `-N` of it. A free ID
 * also writes a variable no style of the site writes. The label gets a number when the site has another style by it.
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
  for (const t of linkOrder(styles.custom)) {
    const value = remapValue(t.value, ids, groups);
    for (let i = 1; i < 1000; i++) {
      const cand = i === 1 ? t.id : `${t.id}-${i}`;
      if (claimed.has(cand)) continue;
      const mine = state.tokens.custom.find((c) => c.id === cand);
      if (mine) {
        if (mine.group === t.group && sameValue(mine.value, value)) {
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
  return { ids, reused, label, groups };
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

interface Entry {
  key: string;
  id: string;
  label: string;
  scheme?: 'dark';
  /** The saved style's own styles this one links to, as they are in the saved style. */
  needs?: string[];
  run: () => void;
}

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
  const { ids, reused, label: newLabel, groups } = placeCustom(state, styles);
  const remap = <T>(v: T): T => remapValue(v, ids, groups);
  const presetVars = varsOf(styles.custom);
  const ownIds = new Set(styles.custom.map((t) => t.id));
  const entries: Entry[] = [];
  const skipped: PresetSkip[] = [];
  const literalFirst = <T extends { link: boolean }>(xs: T[]) => [...xs.filter((x) => !x.link), ...xs.filter((x) => x.link)];

  // The author's own styles, each after the ones it links to.
  for (const t of linkOrder(styles.custom)) {
    if (reused.has(t.id)) continue;
    const id = ids.get(t.id);
    if (!id) {
      skipped.push({ id: t.id, label: t.label, reason: `No ID is free for "${t.label}" in this project.` });
      continue;
    }
    const value = remap(t.value);
    entries.push({
      key: `custom:${t.id}`,
      id: t.id,
      label: t.label,
      needs: refsOf(t.value, presetVars).filter((r) => ownIds.has(r) && r !== t.id),
      run: () => {
        if (state.tokens.custom.length >= MAX_CUSTOM)
          throw new EngineError('INVALID_ARGUMENT', `A project can have at most ${MAX_CUSTOM} of your own site styles.`);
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

  // The theme's styles this theme has too, of the same kind: values first, then links.
  const overrides = Object.entries(styles.overrides).map(([id, v]) => ({ id, value: remap(v), link: isLink(v) }));
  for (const { id, value } of literalFirst(overrides)) {
    const saved = styles.themeTokens[id];
    const label = themeTokens.get(id)?.label ?? saved?.label ?? id;
    const mine = themeTokens.get(id);
    if (!mine) {
      skipped.push({ id, label, reason: `${theme.name} has no "${label}" style.` });
      continue;
    }
    if (saved && saved.group !== mine.group) {
      skipped.push({ id, label, reason: `"${label}" is a different kind of style in ${theme.name}.` });
      continue;
    }
    if (Object.hasOwn(state.tokens.overrides, id) && sameValue(state.tokens.overrides[id], value)) continue;
    entries.push({
      key: `light:${id}`,
      id,
      label,
      needs: refsOf(styles.overrides[id], presetVars).filter((r) => ownIds.has(r)),
      run: () => void tokenSet(state, { type: 'token.set', tokenId: id, value })
    });
  }

  // A dark palette for visitors, made from the light colours as they now are when the site has none yet.
  const mode = styles.colorSchemeMode;
  if (mode && colorSchemeMode(state.tokens) !== mode)
    entries.push({
      key: 'scheme',
      id: 'colorScheme',
      label: 'Dark palette',
      run: () => void tokenSetColorScheme(state, { type: 'token.setColorScheme', mode })
    });
  if (mode) {
    const dark = Object.entries(styles.darkOverrides ?? {}).map(([id, v]) => ({
      from: id,
      id: ids.get(id) ?? id,
      value: remap(v),
      link: isLink(v)
    }));
    for (const { from, id, value } of literalFirst(dark)) {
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
      const has = state.tokens.darkOverrides && Object.hasOwn(state.tokens.darkOverrides, id);
      if (has && hasDarkPalette(state.tokens) && sameValue(state.tokens.darkOverrides![id], value)) continue;
      entries.push({
        key: `dark:${from}`,
        id: from,
        label,
        scheme: 'dark',
        needs: [...(custom ? [from] : []), ...refsOf(styles.darkOverrides![from], presetVars).filter((r) => ownIds.has(r))],
        run: () => void tokenSetDark(state, { type: 'token.set', tokenId: id, value, scheme: 'dark' })
      });
    }
  }

  const motion = styles.motion;
  if (motion)
    entries.push({
      key: 'motion',
      id: 'motion',
      label: 'Motion',
      run: () => void tokenSetMotion(state, { type: 'token.setMotion', motion })
    });
  for (const [family, display] of Object.entries(styles.fontDisplay ?? {}))
    entries.push({
      key: `font:${family}`,
      id: family,
      label: family,
      run: () => void tokenSetFontDisplay(state, { type: 'token.setFontDisplay', family, display })
    });

  // Each entry on its own, undone when refused; the refused tried again while a round lets any in.
  let pending = entries;
  const refusal = new Map<string, string>();
  for (;;) {
    const refused: Entry[] = [];
    for (const e of pending) {
      const before = structuredClone(state.tokens);
      try {
        e.run();
        refusal.delete(e.key);
      } catch (err) {
        if (!(err instanceof EngineError)) throw err;
        state.tokens = before;
        refusal.set(e.key, err.message);
        refused.push(e);
      }
    }
    if (!refused.length || refused.length === pending.length) {
      pending = refused;
      break;
    }
    pending = refused;
  }
  const left = new Set(pending.map((e) => e.key));
  const ownLabel = new Map(styles.custom.map((t) => [t.id, t.label]));
  for (const e of pending) {
    // One that links to one of the saved style's own styles left out was refused for that.
    const gone = e.needs?.find((n) => left.has(`custom:${n}`) || skipped.some((s) => s.id === n && !s.scheme));
    skipped.push({
      id: e.id,
      label: e.label,
      ...(e.scheme ? { scheme: e.scheme } : {}),
      reason: gone ? `It uses "${ownLabel.get(gone) ?? gone}", which was left out.` : refusal.get(e.key)!
    });
  }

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
    const given = new Set(Object.keys(styles.darkOverrides ?? {}).map((k) => ids.get(k) ?? k));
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
  for (const id of [...Object.keys(overrides), ...Object.keys(out.darkOverrides ?? {})]) {
    const def = byId.get(id);
    if (def) out.themeTokens[id] = { group: def.group, label: def.label };
  }
  if (t.motion) out.motion = structuredClone(t.motion);
  if (t.fontDisplay && Object.keys(t.fontDisplay).length) out.fontDisplay = structuredClone(t.fontDisplay);
  return out;
}
