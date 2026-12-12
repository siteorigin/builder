/**
 * A site style (a token) changed in Site styles or Your styles, shown on the canvas the moment it is chosen rather than
 * once its save has been generated, written and published. An editing aid only, like lib/style-preview: the page is
 * told the custom properties the saved token stylesheet will declare (generator/tokens.ts, tokenDeclarations), it
 * shows them over the saved ones until the page has the save, and then lets them go as soon as the page's root shows
 * the same without them (see token-preview.js in the preview bridge). The project, the save and History are
 * untouched: the main process stays the only source of what the page shows.
 *
 * The declarations are worked out by making the change itself, with the engine's own token.set, on a copy of the
 * site's styles, and comparing what the token stylesheet declares before and after: a change the save would refuse
 * shows nothing, and what shows is exactly what the save writes, in the light palette, the dark one, or both. Every
 * style that follows the one changed follows it on the page too, through its var(). A change of font shows nothing
 * early: a family the page does not use yet has no face on it until the save adds one.
 */
import { GRID_COLUMNS } from '@shared/site-grid';
import type { ProjectState, TokenGroup } from '@shared/types';
import type { ThemePack } from '@catalogue/pack';
import { TEXT_VAR_SUFFIXES, tokenVar } from '@shared/styles';
import { effectiveTokens } from '@engine/effective-tokens';
import type { Op } from '@shared/ops';
import { tokenDeclarations, tokenFontFaces, DARK_PALETTE_RULES, type TokenDecl } from '@generator/tokens';
import { tokenSet, tokenSetDark } from '@engine/apply-site';
import { applyVariation } from '@engine/theme-content';
import { applyColorScheme, type ColorSchemeLook } from '@engine/own-color-scheme';
import { recordedVariation } from '@shared/style-variation';

/** One rule of a token preview: a media query and selector the token stylesheet writes, and what it declares there. */
export interface TokenRule {
  media: string;
  selector: string;
  decls: TokenDecl[];
}

/** The most declarations one preview carries, across its rules (as the page's bridge counts them); one that changes more waits for its save. */
export const MAX_TOKEN_DECLS = 96;

type Declared = ReturnType<typeof tokenDeclarations>;
/** What the token stylesheet declares for a state, worked out once per state (a drag asks for it at every step). */
const declaredFor = new WeakMap<ProjectState, Declared>();
function declared(state: ProjectState): Declared {
  let d = declaredFor.get(state);
  if (!d) declaredFor.set(state, (d = tokenDeclarations(state)));
  return d;
}

/** The metrics a text style is declared as, one custom property each (generator/tokens.ts). */
const TEXT_METRICS = TEXT_VAR_SUFFIXES;
/** A text style value's metric, as the custom property it is declared as ends. */
const TEXT_METRIC_OF: Record<string, string> = {
  family: 'family',
  size: 'size',
  lineHeight: 'line-height',
  weight: 'weight',
  tracking: 'tracking',
  transform: 'transform',
  features: 'features',
  variations: 'variations'
};

/** What a change does with a font it changes: refuse to show at all, show the rest without it, or show it too. */
type FontRule = 'refuse' | 'skip' | 'show';

/** The names a style is declared as: one custom property, or a text style's metrics (its family only with `family`). */
function declaredNames(t: { id: string; group: TokenGroup }, metrics: readonly string[] = TEXT_METRICS, family = false): string[] {
  if (t.group === 'text') return metrics.filter((k) => family || k !== 'family').map((k) => `${tokenVar(t.id)}-${k}`);
  // The site's column count also declares its count on a tablet and a phone (#4902), shown together with it.
  if (t.id === GRID_COLUMNS) return [tokenVar(t.id), `${tokenVar(t.id)}-tablet`, `${tokenVar(t.id)}-phone`];
  return [tokenVar(t.id)];
}

/**
 * The rules that show `next` over the saved token stylesheet of `state`: every declaration that changes, and those of
 * the styles `touched` names in each palette whether they change or not. Null when nothing shows, the palette mode
 * changes, or there are more than MAX_TOKEN_DECLS.
 */
function rulesBetween(
  state: ProjectState,
  next: ProjectState,
  touched: { light: Set<string>; dark: Set<string> },
  unchanged: boolean,
  fonts: FontRule
): TokenRule[] | null {
  const before = declared(state);
  const after = tokenDeclarations(next);
  // A change of palette mode is a save's to show (the rules themselves change).
  if (after.mode !== before.mode) return null;
  const tokens = effectiveTokens(next);
  const groupOf = new Map<string, TokenGroup>();
  for (const t of tokens) {
    if (t.group === 'text') for (const k of TEXT_METRICS) groupOf.set(`${tokenVar(t.id)}-${k}`, 'text');
    else groupOf.set(tokenVar(t.id), t.group);
  }
  const was = new Map(before.root);
  const rootNow = new Map(after.root);
  // A declaration the change takes away (a text style that no longer leads anywhere) is a save's to show.
  if (before.root.some(([name]) => !rootNow.has(name))) return null;
  // Nothing the saved state does not already say, unless the caller shows its own values whatever the state says.
  const darkWas = new Map(before.dark ?? []);
  const same = (a: TokenDecl[], b: Map<string, string>) => a.length === b.size && a.every(([n, v]) => b.get(n) === v);
  if (!unchanged && same(after.root, was) && same(after.dark ?? [], darkWas)) return null;
  let root = after.root.filter(([name, value]) => was.get(name) !== value || touched.light.has(name));
  const rootNames = new Set(root.map(([name]) => name));
  const darkNow = new Map(after.dark ?? []);
  let dark: TokenDecl[] = [];
  if (after.mode !== 'single') {
    for (const [name, value] of after.dark ?? [])
      if (darkWas.get(name) !== value || rootNames.has(name) || touched.dark.has(name)) dark.push([name, value]);
    // A colour with no dark value of its own shows its light one in the dark palette: declared there too, for a dark
    // value just taken away, and for a light colour shown here, so this change wins over an earlier one still shown
    // under the dark palette's rules (which are stronger than :root where the visitor's switch is read).
    for (const name of new Set([...darkWas.keys(), ...touched.dark, ...rootNames]))
      if (!darkNow.has(name) && rootNow.has(name) && groupOf.get(name) === 'color') dark.push([name, rootNow.get(name)!]);
  }
  // A font is shown early only where the page has its faces already: a family the page does not use yet has no face
  // on it until the save adds one.
  const fontChange = (name: string, value: string, prev: Map<string, string>) =>
    (groupOf.get(name) === 'font' || (groupOf.get(name) === 'text' && name.endsWith('-family'))) && prev.get(name) !== value;
  if (fonts !== 'show') {
    const rootFont = root.some(([n, v]) => fontChange(n, v, was));
    const darkFont = dark.some(([n, v]) => fontChange(n, v, darkWas));
    if ((rootFont || darkFont) && fonts === 'refuse') return null;
    root = root.filter(([n, v]) => !fontChange(n, v, was));
    dark = dark.filter(([n, v]) => !fontChange(n, v, darkWas));
  }
  if (!root.length && !dark.length) return null;
  const rules: TokenRule[] = [];
  if (root.length) rules.push({ media: 'all', selector: ':root', decls: root });
  if (dark.length && after.mode !== 'single')
    for (const r of DARK_PALETTE_RULES[after.mode]) rules.push({ media: r.media, selector: r.selector, decls: dark });
  // Counted as the page counts them: the dark palette's declarations once for each rule they are written under.
  return rules.reduce((n, r) => n + r.decls.length, 0) > MAX_TOKEN_DECLS ? null : rules;
}

/**
 * The rules that show `ops` (token.set changes, made in order) over the saved token stylesheet of `state`, or null
 * when they cannot show early: the save would refuse them, they change the palette mode or a font, or they declare
 * more than MAX_TOKEN_DECLS properties. What a changed style declares is declared again even where `state` already
 * says the same: the page may still have an earlier save of it (a colour dragged from A to B and back to A, B's save
 * on its way). A light colour with its own dark value has that dark value declared again beside it, so the dark
 * palette still wins where the page shows dark; a dark value taken away is declared as the light value it falls back to.
 */
export function tokenPreviewRules(
  state: ProjectState,
  ops: ReadonlyArray<Op<'token.set'>>,
  { unchanged = true }: { /** False: a change that declares nothing new against `state` shows nothing. */ unchanged?: boolean } = {}
): TokenRule[] | null {
  if (!ops.length) return null;
  const next: ProjectState = { ...state, tokens: structuredClone(state.tokens) };
  try {
    for (const op of ops) {
      if (op?.type !== 'token.set') return null;
      if (op.scheme === 'dark') tokenSetDark(next, op);
      else tokenSet(next, op);
    }
  } catch {
    return null;
  }
  const tokens = effectiveTokens(next);
  // What each style the ops name declares, in the palette each one changes.
  const touched = { light: new Set<string>(), dark: new Set<string>() };
  for (const op of ops) {
    const t = tokens.find((x) => x.id === op.tokenId);
    if (!t) return null;
    // A text style's metrics as the op names them (a size alone leaves the rest to whatever saved them, an earlier
    // change of the same style perhaps still on its way); all of them for a whole style or a reset. Its family is never
    // shown early (below), so it is declared only if it changed, and then refused.
    const metrics =
      op.value && typeof op.value === 'object' && !('token' in op.value)
        ? Object.keys(op.value).flatMap((k) => (Object.hasOwn(TEXT_METRIC_OF, k) ? [TEXT_METRIC_OF[k]] : []))
        : TEXT_METRICS;
    for (const name of declaredNames(t, metrics)) touched[op.scheme === 'dark' ? 'dark' : 'light'].add(name);
  }
  return rulesBetween(state, next, touched, unchanged, 'refuse');
}

/** The face files a token stylesheet's @font-face rules load. */
const faceFiles = (css: string) => new Set([...css.matchAll(/src: url\('([^']+)'\)/g)].map((m) => m[1]));

/**
 * The rules that show a theme style variation (`null`: the theme's own look), or one of the author's own color schemes
 * (#5601), as the save of theme.applyVariation (token.applyColorScheme) will, over the saved token stylesheet of
 * `state` (#4594): the engine's own applyVariation (applyColorScheme) on a copy of the site's styles, and every style a
 * variation of the theme sets declared again (and every color, for a scheme), so the page shows this look over an
 * earlier save still on its way. A font the look changes shows too where the page has every face the save would
 * declare; otherwise the rest of the look shows and the font waits for the save. Null when nothing shows (with
 * `unchanged` false: the site already has the look), the variation is not the theme's, or it cannot show early.
 */
export function variationPreviewRules(
  state: ProjectState,
  pack: ThemePack,
  look: string | null | ColorSchemeLook,
  { unchanged = true }: { unchanged?: boolean } = {}
): TokenRule[] | null {
  if (pack.id !== state.site.themeId) return null;
  if (typeof look === 'string' && !pack.styleVariations?.some((v) => v.id === look)) return null;
  const next: ProjectState = { ...state, tokens: structuredClone(state.tokens) };
  try {
    if (look && typeof look === 'object') applyColorScheme(next, look);
    else applyVariation(next, pack, look);
  } catch {
    return null;
  }
  const tokens = effectiveTokens(next);
  const ids = new Set([
    ...(pack.styleVariations ?? []).flatMap((v) => Object.keys(v.tokens)),
    ...Object.keys(recordedVariation(state.tokens)?.tokens ?? {}),
    ...(look && typeof look === 'object' ? pack.tokens.filter((t) => t.group === 'color').map((t) => t.id) : [])
  ]);
  const light = new Set<string>();
  for (const t of tokens) if (ids.has(t.id)) for (const name of declaredNames(t)) light.add(name);
  const was = faceFiles(tokenFontFaces(state));
  const faces = [...faceFiles(tokenFontFaces(next))].every((f) => was.has(f));
  return rulesBetween(state, next, { light, dark: new Set() }, unchanged, faces ? 'show' : 'skip');
}

// ---------------------------------------------------------------------------
// The way to the canvas
// ---------------------------------------------------------------------------

/**
 * What the canvas does with a token preview: show it (false when it cannot now; `pointed`: an option pointed at, kept
 * while it is, never handed to a save), hand it to a save, or end it.
 */
export interface TokenPreviewSink {
  show(id: string, seq: number, rules: TokenRule[], pointed?: boolean): boolean;
  handoff(id: string, seq: number, revision: number): void;
  clear(id: string, seq: number): void;
}

/** Set while a canvas is shown and ready for its page to be told (see Canvas). Not React state: nothing renders for it. */
let sink: TokenPreviewSink | null = null;
export function setTokenPreviewSink(s: TokenPreviewSink | null): void {
  sink = s;
  // A look pointed at, taken off while there was none (see clearPointed).
  if (s && unclearedPointed !== null) {
    if (pointedSeq !== unclearedPointed) s.clear(POINTED_ID, unclearedPointed);
    unclearedPointed = null;
  }
}

let seq = 0;
/** The change each control shows now, by its id, until its save is answered: its number and the properties it declares. */
const shownNow = new Map<string, { n: number; names: Set<string> }>();

/** One change shown: what its save is handed, or how it is taken off the canvas unsaved. Bound to that change alone. */
export interface TokenPreview {
  /** Hand the change over to its save (what commitOps returns) as it settles: to the revision it made, or off the canvas. */
  handOver(saved: unknown): void;
  /** Take it off the canvas, unsaved: typed text put back, or a value the control could not send. */
  cancel(): void;
}

/** The controls whose change shown now is text being typed (showTyped), not yet sent, with the style each is of. */
const typedNow = new Map<string, string>();

/** Take a control's change off the canvas, if it shows one. */
export function endTokenPreview(id: string): void {
  typedNow.delete(id);
  const now = shownNow.get(id);
  if (!now) return;
  shownNow.delete(id);
  sink?.clear(id, now.n);
}

/**
 * Take changes shown for text being typed off the canvas, the fields typed in having gone: every one, or those of the
 * styles `of` names (the colours, when the other palette's fields take their place).
 */
export function endTypedPreviews(of?: (tokenId: string) => boolean): void {
  for (const [id, tokenId] of [...typedNow]) if (!of || of(tokenId)) endTokenPreview(id);
}

/**
 * Show `ops` on the canvas now, keyed by `id` (one control: a later change there takes its place), and return the
 * change shown, or null when it cannot show. A change that cannot show takes the control's last one off, so the page
 * never shows a value the control no longer has. Another control's change still on its way, declaring the same
 * property, keeps this one waiting for its save: which of the two is written last is the saves' to say.
 *
 * Whatever the returned change is handed or told later applies to it alone: a newer change of the same control has
 * taken its place by then (an earlier step of a colour dragged on, whose save comes back late), and is left to its own.
 */
export function previewTokens(
  id: string,
  state: ProjectState | undefined,
  ops: ReadonlyArray<Op<'token.set'>>,
  opts?: { unchanged?: boolean }
): TokenPreview | null {
  // What shows now is this change (showTyped marks it typed again once it shows).
  typedNow.delete(id);
  return showRules(id, sink && state ? tokenPreviewRules(state, ops, opts) : null);
}

/**
 * Show `rules` under control `id` (see previewTokens). `waits`: another control's change still on its way, declaring
 * the same property, keeps this one waiting for its save. A theme style variation chosen never waits: it is a whole
 * look, saved after whatever was sent before it.
 */
function showRules(id: string, rules: TokenRule[] | null, waits = true): TokenPreview | null {
  const s = sink;
  const names = new Set(rules?.flatMap((r) => r.decls.map(([name]) => name)));
  const clash = waits && [...shownNow].some(([other, o]) => other !== id && [...o.names].some((k) => names.has(k)));
  if (!s || !rules || clash) {
    endTokenPreview(id);
    return null;
  }
  const n = ++seq;
  if (!s.show(id, n, rules)) {
    endTokenPreview(id);
    return null;
  }
  shownNow.set(id, { n, names });
  const mine = () => shownNow.get(id)?.n === n;
  const end = () => {
    if (!mine()) return;
    shownNow.delete(id);
    sink?.clear(id, n);
  };
  let handed = false;
  return {
    handOver(saved) {
      if (handed || !mine()) return;
      handed = true;
      void Promise.resolve(saved).then(
        (r) => {
          if (!mine()) return;
          const res = r as { ok?: boolean; revision?: number } | null | undefined;
          if (res && res.ok && typeof res.revision === 'number') {
            shownNow.delete(id);
            sink?.handoff(id, n, res.revision);
          } else end();
        },
        () => end()
      );
    },
    cancel() {
      if (!handed) end();
    }
  };
}

/** The control a token's change is shown for: one per style and palette, so its typed text and its save share it. */
export const tokenPreviewId = (op: Pick<Op<'token.set'>, 'tokenId' | 'scheme'>) =>
  `token:${op.scheme === 'dark' ? 'dark' : 'light'}:${op.tokenId}`;

/**
 * A token change's save lane (store.ts saveInLane, #4596): the token in its palette, and for a patch of a text style
 * (its size, its weight), the fields it changes, so a newer patch of one field never takes the place of another's.
 */
export const tokenLane = (op: Pick<Op<'token.set'>, 'tokenId' | 'scheme' | 'value'>): string => {
  const v = op.value;
  const fields = v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).sort() : [];
  return JSON.stringify([tokenPreviewId(op), fields]);
};

/**
 * A token change sent: shown on the canvas at once, and handed to its save (`commit`, which returns what commitOps
 * does). One a colour picker shows itself (`shown: false`) is only saved: the picker hands each pick's save over.
 */
export function sendTokens<T>(
  state: ProjectState | undefined,
  ops: ReadonlyArray<Op<'token.set'>>,
  commit: () => Promise<T>,
  shown = true
): Promise<T> {
  const preview = shown && ops.length ? previewTokens(tokenPreviewId(ops[0]), state, ops) : null;
  const saved = commit();
  preview?.handOver(saved);
  return saved;
}

/**
 * A value being typed for a token, shown on the canvas as it is typed (null: the text is no value, or was put back,
 * and nothing shows). A value the project already has shows nothing. Its save, sent under the same control, takes it
 * over (sendTokens).
 */
export function showTyped(state: ProjectState | undefined, op: Op<'token.set'>, value: unknown): void {
  const id = tokenPreviewId(op);
  // Nothing to show: only what was typed goes, never a change the control sent since (a pick, a save on its way).
  if (value === null || value === undefined) return void (typedNow.has(id) && endTokenPreview(id));
  if (previewTokens(id, state, [{ ...op, value } as Op<'token.set'>], { unchanged: false })) typedNow.set(id, op.tokenId);
}

// ---------------------------------------------------------------------------
// A theme style variation pointed at or chosen (#4594)
// ---------------------------------------------------------------------------

/** The look pointed at in Site styles' variations, shown until the pointer or focus leaves it: one at a time. */
const POINTED_ID = 'variation:pointed';
/** The look chosen, kept until the page shows its save. */
const CHOSEN_ID = 'variation:chosen';
let chosen = 0;
let pointedSeq: number | null = null;

/**
 * Show `rules` as the look pointed at, in place of the one shown before (null: none, the page shows what it has), and
 * say whether it shows. Never saved: nothing is written and History is untouched. Not one of the changes on their way
 * to a save (shownNow), so none waits for it, and it waits for none: the newest thing shown, it shows over them all
 * until it goes.
 */
export function pointTokens(rules: TokenRule[] | null): boolean {
  const s = sink;
  const n = ++seq;
  // Shown in the last one's place in one step on the page, so nothing between them is ever painted.
  if (rules && s?.show(POINTED_ID, n, rules, true)) {
    pointedSeq = n;
    return true;
  }
  if (pointedSeq !== null) clearPointed(pointedSeq);
  pointedSeq = null;
  return false;
}

/**
 * Take the look pointed at off the page. Without a canvas just now (it hands its port over as it renders again), the
 * next one told takes it off: the page keeps a look pointed at until it is told.
 */
let unclearedPointed: number | null = null;
function clearPointed(n: number): void {
  if (sink) sink.clear(POINTED_ID, n);
  else unclearedPointed = n;
}

/**
 * Choose a look: shown at once as the change of its own save (in place of the look pointed at, with nothing between)
 * and kept until the page shows that save, or the save is refused or fails, then the look pointed at comes off. Returns
 * what `save` returns.
 */
export function chooseTokens<R>(rules: TokenRule[] | null, save: () => R): R {
  // Each choice under its own id: a second chosen before the first's save answers shows over it, and the first stays
  // under it until its own save is answered (a refused second then shows the first, not the look before both).
  const shown = showRules(`${CHOSEN_ID}:${++chosen}`, rules, false);
  pointTokens(null);
  let saved: R;
  try {
    saved = save();
  } catch (e) {
    shown?.cancel();
    throw e;
  }
  shown?.handOver(saved);
  return saved;
}
