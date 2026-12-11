/**
 * Adopting a design variation (#5177, shared/variation-adopt.ts), worked out from two sites alone: the site on the
 * canvas (`current`) and a conversation branch's design (`source`), as the project and the branch's design state read
 * them. Pure: what it returns is the site as adopting would leave it, which the session checks and saves as one step,
 * or the reason it refuses (EngineError). Nothing of `current` or `source` is changed.
 *
 * Whatever a picked item needs comes with it when the site lacks it: the components a section places (and those they
 * place or import), the library media it shows or links to, the site's own styles it uses, and for a style, the styles
 * it links to and the project fonts it names. What the site already has the same is used as it is. What it has under
 * the same ID but different (a component changed in either design, an image replaced) is never overwritten, since
 * everything else of the site that uses it would change too: the item is refused, saying why.
 */
import type { AssetRecord, ComponentDefinition, GraphNode, PageDoc, ProjectState, StylePreset, TokenDef, TokensDoc } from '@shared/types';
import { linkedIds, MAX_STYLE_PRESETS, presetById, sitePresets } from '@shared/element-presets';
import { otherThemeRefusal, pickedAnything, type VariationPick, type WholeOnlyChange, type WholeOnlyKind } from '@shared/variation-adopt';
import { sameValue } from '@shared/same';
import { findEntry } from '@shared/collections';
import { redirectRecords } from '@shared/redirects';
import { fontStackEntries, isGenericEntry, projectFontFamilies, stackEntryName } from '@shared/fonts';
import { translationClash, translationClashMessage, translationGroup } from '@shared/languages';
import { tokenVarIndex, type TokenVarTarget } from '@shared/token-refs';
import { defFile } from '@shared/component-paths';
import { EngineError, fail, subtreeIds } from './tree';
import { sameValue as sameJson } from './restore';
import { clone } from './install';
import { isDocumentLink, own } from './apply-helpers';
import { definitionIconTokens, iconTokenPlaces } from './image-uses';
import { codeImports } from './code-imports';
import { assertNoTokenCycles, madeDarkPalette, tokenSetColorScheme } from './apply-site';
import { settleTranslationReview } from './translation-review';
import { placePage } from './page-place';
import { effectiveTokens, siteTokens } from './effective-tokens';
import { elementDefaultUses, literalTokenUses } from './tokens';

/** What adopting picked items leaves: the site, and what came with the items that was not picked, by ID. */
export interface AdoptedPick {
  state: ProjectState;
  carried: { components: string[]; assets: string[]; tokens: string[]; presets: string[] };
  /** Every library item the picked items use, carried or the site's already: each one's files must be there. */
  used: string[];
}

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const quoted = (s: string) => `“${s}”`;

/** A page's name as the author knows it. */
const pageName = (p: PageDoc) => p.title?.trim() || p.route || 'Untitled page';

/**
 * The site's whole design as `source` has it (#5177), in place of `current`'s: its pages, styles, components, media
 * library, collections and settings. What is the project's rather than its design stays as `current` has it: its
 * identity (named as the site it holds now, #2755), its brief, its to-do list, its handover note and its record of what
 * was exported, as restoring a saved version keeps them.
 */
export function adoptWhole(current: ProjectState, source: ProjectState): ProjectState {
  const next: ProjectState = clone(source);
  next.manifest =
    source.site.name === current.manifest.name ? clone(current.manifest) : { ...clone(current.manifest), name: source.site.name };
  for (const key of ['brief', 'tasks', 'handover', 'published'] as const) {
    if (current[key]) (next as unknown as Record<string, unknown>)[key] = clone(current[key]);
    else delete next[key];
  }
  // Who can see the site, and the password that keeps it private, are the project's: a design never unlocks it.
  const site = next.site as unknown as Record<string, unknown>;
  for (const key of SITE_VISIBILITY) {
    if (current.site[key] !== undefined) site[key] = clone(current.site[key]);
    else delete site[key];
  }
  return next;
}

/** The site's Site visibility settings (#2618): who can see it, its password, its holding page and search listing. */
const SITE_VISIBILITY = ['visibility', 'password', 'holdingPage', 'noindex'] as const;

/**
 * What applying `source`'s whole design to `current` changes that picking everything Choose changes offers of it
 * (`offered`, shared/variation-adopt.ts offeredPick) does not (#5407): the site as adoptWhole leaves it compared with
 * the site as adoptPicked leaves it with all of that ticked, so whatever picked items bring with them (their components,
 * media and styles, their place among the pages, the old addresses kept working for them) never counts. The pages and
 * styles the list offers are never named here, whether or not they can be taken.
 *
 * When they can't all be taken together, the pages alone are; when those can't be either (one using a component that
 * is different here, say), what an offered page could bring can't be told from what only the whole design brings, so
 * that is left out and the rest named (a component or image changed or taken away, the shared header, the settings),
 * and the list's own rows say why theirs can't be taken. The pick is adoptPicked's
 * alone: what applying also checks of the site as a whole (a link to a section, a project that loads) the list says as
 * each item is ticked.
 */
export function wholeOnlyChanges(
  current: ProjectState,
  source: ProjectState,
  offered: VariationPick,
  opts: AdoptOptions = {}
): WholeOnlyChange[] {
  const whole = adoptWhole(current, source);
  // Everything offered, as the author would tick it all; else its pages without its styles (a style that can't be taken
  // away here, say). Each pick copies the whole site, so there are never more than these two.
  let picked = current;
  const pick = (p: VariationPick) => {
    try {
      picked = adoptPicked(current, source, p, 'the variation', opts).state;
      return true;
    } catch (e) {
      if (e instanceof EngineError) return false;
      throw e;
    }
  };
  const hasStyles = !!(offered.tokens?.length || offered.colorScheme);
  const took =
    !pickedAnything(offered) || pick(offered)
      ? 'all'
      : hasStyles && offered.pages?.length && pick({ pages: offered.pages })
        ? 'pages'
        : null;
  // With the styles not taken, what they or a refused page would bring (a font in the library, a component) can't be
  // told from what only the whole design adds, so only what the site has that the branch changes or takes away is named.
  // Refused, so is what placing an offered page does: a new one regroups the whole list of pages, and one that moves or
  // is new keeps the old addresses working that it leaves (as do those published there before it), and takes over the
  // address it is at.
  const listed = new Set(offered.pages ?? []);
  const mine = (record: Record<string, unknown> | undefined, id: string) => took === 'all' || !!own(record ?? {}, id);
  const routeIn = (s: ProjectState, id: string) => {
    const route = own(s.pages, id)?.route;
    return typeof route === 'string' ? route.toLowerCase() : null;
  };
  const placesNew = [...listed].some((id) => !own(current.pages, id));
  const claimed = new Set([...listed].flatMap((id) => routeIn(whole, id) ?? []));
  const touched = new Set([...claimed, ...[...listed].flatMap((id) => routeIn(current, id) ?? [])]);
  // As documents, whatever order a record's keys were made or read in: a collection read back from History lists its
  // entries by file, the open site in the order they were made.
  const differs = (a: unknown, b: unknown) => !sameJson(a ?? null, b ?? null);
  const out: WholeOnlyChange[] = [];
  const add = (kind: WholeOnlyKind, names?: string[]) => out.push(names?.length ? { kind, names } : { kind });
  /** The IDs of two records whose entries differ (or that `also` says do), each kept by `keep`, with each one's name. */
  const changed = <T>(
    a: Record<string, T> = {},
    b: Record<string, T> = {},
    name: (v: T, id: string) => string,
    keep: (id: string) => boolean = () => true,
    also: (id: string) => boolean = () => false
  ) =>
    [...new Set([...Object.keys(b), ...Object.keys(a)])]
      .filter((id) => keep(id) && (differs(own(a, id), own(b, id)) || also(id)))
      .map((id) => name((own(b, id) ?? own(a, id)) as T, id));

  const { shell: shellA, globalCss: cssA, pageOrder: orderA, themeId: themeA, redirects: _a, ...siteA } = picked.site;
  const { shell: shellB, globalCss: cssB, pageOrder: orderB, themeId: themeB, redirects: _b, ...siteB } = whole.site;
  if (differs(shellA?.header, shellB?.header)) add('header');
  if (differs(shellA?.footer, shellB?.footer)) add('footer');
  if ((cssA ?? '') !== (cssB ?? '')) add('globalCss');
  // The theme and its release. A component's pin goes with its definition (a picked one brings it), so it is told there.
  const release = (lock: ProjectState['themeLock'] | undefined) => lock && { ...lock, components: undefined };
  const otherTheme = themeA !== themeB || differs(release(picked.themeLock), release(whole.themeLock));
  if (otherTheme) add('theme');
  // On another theme, its styles go with it. Otherwise the style settings no row offers (motion, the style variation the
  // site was set from, how fonts load), and the styles themselves when every one the list offers was taken: those that
  // couldn't be are the list's to explain.
  if (!otherTheme) {
    // The site's element defaults (#5386) are one of them.
    const settings = (t: TokensDoc) => ({
      motion: t.motion,
      variation: t.variation,
      fontDisplay: t.fontDisplay,
      elementDefaults: t.elementDefaults
    });
    const values = ({ motion: _m, variation: _v, fontDisplay: _f, elementDefaults: _e, ...rest }: TokensDoc) => rest;
    if (
      differs(settings(picked.tokens), settings(whole.tokens)) ||
      (took === 'all' && differs(values(picked.tokens), values(whole.tokens)))
    )
      add('styles');
  }
  const pins = (s: ProjectState) => s.themeLock?.components ?? {};
  const components = changed(
    picked.components,
    whole.components,
    (d, id) => str(d?.name) || id,
    (id) => mine(current.components, id),
    (id) => differs(own(pins(picked), id), own(pins(whole), id))
  );
  if (components.length) add('components', components);
  const collections = changed(picked.collections, whole.collections, (c, id) => str(c?.settings?.name) || id);
  if (collections.length) add('collections', collections);
  const media = changed(
    picked.assets?.assets,
    whole.assets?.assets,
    (a, id) => str(a?.name) || id,
    (id) => mine(current.assets?.assets, id)
  );
  if (media.length || differs({ ...picked.assets, assets: null }, { ...whole.assets, assets: null })) add('media', media);
  // Pages the list offers are taken whole when picked, so only the others' own settings (their search and sharing
  // details, a page that hides the header) are changed by the whole design alone.
  const settled = (p: PageDoc | undefined) => p && { ...p, translationReview: undefined };
  const pageSettings = Object.keys(whole.pages)
    .filter((id) => !listed.has(id) && own(picked.pages, id) && differs(settled(picked.pages[id]), settled(whole.pages[id])))
    .map((id) => pageLabel(whole.pages[id]));
  if (pageSettings.length) add('pageSettings', pageSettings);
  const both = (id: string) => !!own(picked.pages, id) && !!own(whole.pages, id);
  if ((took || !placesNew) && differs((orderA ?? []).filter(both), (orderB ?? []).filter(both))) add('pageOrder');
  const removed = Object.keys(picked.pages)
    .filter((id) => !own(whole.pages, id))
    .map((id) => pageLabel(picked.pages[id]));
  if (removed.length) add('removedPages', removed);
  // The old addresses each keeps working, as the website gets them: one a picked page leaves is kept for it in the site's
  // redirects, where the whole design keeps it through what the site has published, and the two are one. A folder's
  // address is one whatever its case, as the website keeps them; a file's is as it is spelled.
  const kept = (s: ProjectState) =>
    new Set(
      redirectRecords(s)
        .filter(
          (r) =>
            !!took ||
            !(
              (r.from.endsWith('/') && claimed.has(r.from.toLowerCase())) ||
              (!r.custom && ((r.pageId && listed.has(r.pageId)) || (r.from.endsWith('/') && touched.has(r.from.toLowerCase()))))
            )
        )
        .map((r) =>
          JSON.stringify(
            Object.entries({ ...r, from: r.from.endsWith('/') ? r.from.toLowerCase() : r.from })
              .filter(([, v]) => v !== undefined)
              .sort(([a], [b]) => (a < b ? -1 : 1))
          )
        )
    );
  const [keptA, keptB] = [kept(picked), kept(whole)];
  const redirects = keptA.size !== keptB.size || [...keptB].some((r) => !keptA.has(r));
  if (redirects || differs(siteA, siteB)) add('settings');
  if (differs(picked.sources, whole.sources)) add('sources');
  if (differs(picked.authors, whole.authors)) add('authors');
  return out;
}

/** A page's name for the list, whatever a document damaged by hand holds. */
const pageLabel = (p: PageDoc) => str(p?.title) || str(p?.route) || 'Untitled page';

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** What adopting picked items may be told of the variation beyond its documents. */
export interface AdoptOptions {
  /**
   * The theme's own styles as the variation's design state stored them (#5171): a style it leaves at its theme's value
   * shows that value, which this site's installed release of the theme may not have.
   */
  themeTokens?: readonly TokenDef[];
}

/**
 * The site as `current` with what `pick` names taken from `source` (a variation called `from`), and whatever those need
 * that the site lacks. Refuses (throws) an item that isn't in the variation, one the site can't take as it is, and one
 * whose needs the site has under the same name but different.
 */
export function adoptPicked(
  current: ProjectState,
  source: ProjectState,
  pick: VariationPick,
  from: string,
  opts: AdoptOptions = {}
): AdoptedPick {
  const next = clone(current);
  const picked = new Set<string>(pick.tokens ?? []);
  const carried = { components: new Set<string>(), assets: new Set<string>(), tokens: new Set<string>(), presets: new Set<string>() };
  // As the variation shows its styles: those left at its theme's value as the release it was made with had them.
  const shown = opts.themeTokens ? siteTokens(source.site.themeId, source.tokens, 'light', opts.themeTokens) : effectiveTokens(source);
  const ctx: Ctx = {
    current,
    source,
    next,
    from,
    carried,
    picked,
    used: new Set(),
    removed: [],
    followed: new Set(),
    shown: new Map(shown.map((t) => [t.id, t.value])),
    groups: new Map(shown.map((t) => [t.id, t.group])),
    vars: tokenVarIndex(shown),
    themeTokens: opts.themeTokens
  };

  // Styles first, so the sections and pages picked use them, and a palette turned on is made from them.
  if (picked.size || pick.colorScheme) {
    if (source.site.themeId !== current.site.themeId) fail(otherThemeRefusal(from));
    const known = new Set([...effectiveTokens(current), ...effectiveTokens(source)].map((t) => t.id));
    for (const id of picked) {
      if (!known.has(id)) fail(`${quoted(from)} has no style ${quoted(id)}.`);
      takeToken(ctx, id);
    }
    if (pick.colorScheme) {
      const mode = source.tokens.colorSchemeMode;
      const to = mode === 'system' || mode === 'toggle' ? mode : 'single';
      const dark = source.tokens.darkOverrides;
      if (to !== 'single' && !darkOn(current) && record(dark)) {
        // Turned on here, the dark palette is the variation's as it shows it, never one made from this site's colours:
        // with the site's own colours it gives a dark colour to, and those its dark colours link to.
        next.tokens.colorSchemeMode = to;
        next.tokens.darkOverrides = clone(dark);
        delete next.tokens.darkPending;
        carryMissingStyles(ctx, Object.values(dark), Object.keys(dark));
      } else tokenSetColorScheme(next, { type: 'token.setColorScheme', mode: to });
    }
  }

  // Whole pages, then sections of the pages the site has, each once: a section of a page picked whole comes with it.
  const pages = [...new Set(pick.pages ?? [])];
  const items: Item[] = [];
  for (const pageId of pages) {
    const doc = own(source.pages, pageId);
    if (!doc) fail(`${quoted(from)} has no such page.`);
    const was = own(current.pages, pageId);
    const page: PageDoc = clone(doc);
    // What its other versions in other languages wait on is about them as they are here (as restoring a page keeps it).
    if (was?.translationReview) page.translationReview = clone(was.translationReview);
    else delete page.translationReview;
    next.pages[pageId] = page;
    placePage(next, pageId, page, was);
    // Its search and sharing settings name media too, as the library counts its uses (engine/asset-places.ts).
    const sharing = typeof page.seo?.socialImage === 'string' ? [page.seo.socialImage] : [];
    items.push({ label: pageName(page), nodes: Object.values(page.nodes), extra: [page.seo], assets: sharing });
  }
  // Every page picked is in before their languages are compared: two that swap languages are each other's.
  for (const pageId of pages) {
    const page = next.pages[pageId];
    const group = translationGroup(page);
    const clash = group && !translationClash(current, group) ? translationClash(next, group) : null;
    if (clash) fail(`${quoted(pageName(page))} can’t be brought on its own: ${translationClashMessage(clash)}`);
  }
  const byPage = new Map<string, Set<string>>();
  for (const s of pick.sections ?? []) {
    if (pages.includes(s.pageId)) continue;
    let set = byPage.get(s.pageId);
    if (!set) byPage.set(s.pageId, (set = new Set()));
    set.add(s.sectionId);
  }
  for (const [pageId, ids] of byPage) items.push(...takeSections(ctx, pageId, ids));
  if (pages.length) settleTranslationReview(current, next);

  // What they need, then the styles' own needs, which those may have added to.
  for (const item of items) bringNeeds(ctx, item);
  for (const id of new Set([...picked, ...carried.tokens, ...ctx.followed])) takeFonts(ctx, id);
  // A style of the site's own taken away, never from under CSS text that still names its variable once all is in.
  for (const { id, label } of ctx.removed) {
    const literal = literalTokenUses(next, id);
    if (literal.length)
      fail(`${quoted(from)} has no ${quoted(label)} style, and here it is written into ${literal.join(', ')}. Change those first.`);
    // Nor from under an element's default, which only ever holds a site style (#5386), as taking it away here refuses.
    const elements = elementDefaultUses(next, id);
    if (elements.length)
      fail(
        `${quoted(from)} has no ${quoted(label)} style, and here it is the site's default for ${elements.join(', ')}. Change those first.`
      );
  }
  assertNoTokenCycles(next);
  return {
    state: next,
    carried: {
      components: [...carried.components],
      assets: [...carried.assets],
      tokens: [...carried.tokens],
      presets: [...carried.presets]
    },
    used: [...ctx.used]
  };
}

/**
 * A picked page or section: its name, its nodes, what else of it may name media or styles, and library items it names
 * by ID alone (a page's sharing image).
 */
interface Item {
  label: string;
  nodes: GraphNode[];
  extra?: unknown[];
  assets?: string[];
}

interface Ctx {
  current: ProjectState;
  source: ProjectState;
  next: ProjectState;
  from: string;
  /** The picked item whose needs are being brought, as the author knows it. */
  item?: string;
  carried: { components: Set<string>; assets: Set<string>; tokens: Set<string>; presets: Set<string> };
  picked: ReadonlySet<string>;
  /** The library media the picked items use, whether the site had them already or they came with the items. */
  used: Set<string>;
  /** The site's own styles taken away, as the variation has none of them. */
  removed: Array<{ id: string; label: string }>;
  /** Styles a picked one links to that the site has the same: their fonts' files are used all the same. */
  followed: Set<string>;
  /** Each style's value as the variation shows it, theme defaults included. */
  shown: ReadonlyMap<string, TokenDef['value']>;
  /** Each style's kind (a colour, a font, a text style…), in the variation. */
  groups: ReadonlyMap<string, TokenDef['group']>;
  /** The CSS variables the variation's styles write, back to the style (`var(--so-color-brand)`). */
  vars: ReadonlyMap<string, TokenVarTarget>;
  themeTokens?: readonly TokenDef[];
}

/** Whether a site shows its visitors a dark palette. */
const darkOn = (s: ProjectState) => s.tokens.colorSchemeMode === 'system' || s.tokens.colorSchemeMode === 'toggle';

/**
 * Of the styles `carried` (brought along unpicked when picking from `source`), those `current` sets otherwise than
 * `base`, the design both started from (#5437): taking one would undo a change made on `current`'s branch since. Its
 * dark colour counts only where it is taken: `source` shows a dark palette, or takes the style away.
 */
/**
 * `state` with its dark palette as it keeps one, or as turning one on would first make it from its colours (with the
 * colours staged for it), for telling a dark colour changed from one only made (#5437). Never changes `state`.
 */
export function withDarkPalette(state: ProjectState): ProjectState {
  const t = state.tokens;
  const kept = record(t.darkOverrides) ? t.darkOverrides : null;
  // One showing a dark palette shows what it keeps (its light colours, with none kept): never one it never made.
  if ((kept && !t.darkPending) || darkOn(state)) return state;
  const made = { ...madeDarkPalette(state), ...kept };
  const tokens = { ...t, darkOverrides: made };
  delete tokens.darkPending;
  return { ...state, tokens };
}

export function carriedOverEdits(
  base: ProjectState,
  current: ProjectState,
  source: ProjectState,
  carried: readonly string[],
  palettes = false
): string[] {
  // The palettes picked turn a dark palette on here with the variation's whole dark palette: that decides the dark
  // colours, ticked as a change of their own.
  const paletteDark = palettes && darkOn(source) && !darkOn(current);
  // A style the variation doesn't define, where the site does, is taken away with its dark colour too (takeToken).
  const takesDark = (id: string) =>
    !paletteDark && (darkOn(source) || (!tokenEntry(source.tokens, id).custom && !!tokenEntry(current.tokens, id).custom));
  const entry = (s: ProjectState, id: string) => {
    const e = tokenEntry(s.tokens, id);
    return takesDark(id) ? e : { ...e, dark: undefined };
  };
  // Changed here since, and taken as something else: one the variation has as the site has it now undoes nothing.
  return carried.filter((id) => !sameJson(entry(base, id), entry(current, id)) && !sameJson(entry(source, id), entry(current, id)));
}

/** What a site's documents say of one style: its own definition, its override of the theme's, and its dark colour. */
function tokenEntry(t: TokensDoc, id: string) {
  const custom = Array.isArray(t.custom) ? t.custom.find((d) => d.id === id) : undefined;
  const override = record(t.overrides) && Object.hasOwn(t.overrides, id) ? t.overrides[id] : undefined;
  const dark = record(t.darkOverrides) && Object.hasOwn(t.darkOverrides, id) ? t.darkOverrides[id] : undefined;
  return { custom, override, dark };
}

/**
 * Style `id` as the variation sets it, in the site's documents: its own definition (added, replaced, or gone when the
 * variation has none), its override of the theme's, and its dark colour when the variation keeps a dark palette. Then
 * every style it links to that the site sets otherwise, so it shows as it does in the variation.
 */
function takeToken(ctx: Ctx, id: string) {
  const { source, next } = ctx;
  const src = tokenEntry(source.tokens, id);
  const now = tokenEntry(next.tokens, id);
  const t = next.tokens;
  if (!Array.isArray(t.custom)) t.custom = [];
  const at = t.custom.findIndex((d) => d.id === id);
  if (src.custom) {
    if (at >= 0) t.custom[at] = clone(src.custom);
    else t.custom.push(clone(src.custom));
  } else if (at >= 0) {
    // Taken away as the variation has none of it, with its dark colour: what CSS text still names it is checked once
    // everything is in.
    ctx.removed.push({ id, label: t.custom[at].label });
    t.custom.splice(at, 1);
    if (record(t.darkOverrides)) delete t.darkOverrides[id];
  }
  if (!record(t.overrides)) t.overrides = {};
  if (src.override !== undefined) t.overrides[id] = clone(src.override);
  else delete t.overrides[id];
  // Left at its theme's value in a release of the theme this site doesn't have: set here as the variation shows it.
  const archived = archivedValue(ctx, id, src);
  if (archived !== undefined) t.overrides[id] = clone(archived);
  // A dark colour only where the variation shows a dark palette: one without (a dark record it keeps while its palette
  // is off included) leaves the site's dark colour as it is, as the list of changes shows only the light one.
  const dark = darkOn(source) ? src.dark : undefined;
  if (darkOn(source) && record(source.tokens.darkOverrides)) {
    if (src.dark !== undefined) {
      // Never made here: it waits, as an imported component's dark colours do, for the palette to be turned on.
      if (!record(t.darkOverrides)) {
        t.darkOverrides = {};
        t.darkPending = true;
      }
      t.darkOverrides[id] = clone(src.dark);
    } else if (now.dark !== undefined && record(t.darkOverrides)) delete t.darkOverrides[id];
  }
  followLinks(ctx, [src.custom?.value, src.override ?? ctx.shown.get(id), dark], new Set([id]));
}

/**
 * The value the variation shows for style `id` (whose entry there is `src`) when it leaves it at its theme's value as a
 * release this site doesn't have gave it, and that differs from this site's: undefined otherwise.
 */
function archivedValue(ctx: Ctx, id: string, src: ReturnType<typeof tokenEntry>): TokenDef['value'] | undefined {
  if (src.custom || src.override !== undefined) return undefined;
  const stored = ctx.themeTokens?.find((d) => d.id === id);
  const here = stored && effectiveTokens(ctx.next).find((d) => d.id === id);
  return stored && here && !sameValue(stored.value, here.value) ? stored.value : undefined;
}

/**
 * The styles `values` link to, in the variation: each the site sets otherwise comes too, so the picked style shows as
 * it does there. One the site has the same is followed on, since what it links to may differ.
 */
function followLinks(ctx: Ctx, values: unknown[], seen: Set<string>) {
  for (const linked of tokenRefs(ctx, values)) {
    if (seen.has(linked)) continue;
    seen.add(linked);
    if (ctx.picked.has(linked) || ctx.carried.tokens.has(linked)) continue;
    const src = tokenEntry(ctx.source.tokens, linked);
    const now = tokenEntry(ctx.next.tokens, linked);
    // The same here, its dark colour aside where the variation shows none, and its theme's value the same too.
    const same = darkOn(ctx.source) ? sameValue(src, now) : sameValue({ ...src, dark: undefined }, { ...now, dark: undefined });
    if (same && archivedValue(ctx, linked, src) === undefined) {
      ctx.followed.add(linked);
      followLinks(ctx, [src.custom?.value, src.override ?? ctx.shown.get(linked), darkOn(ctx.source) ? src.dark : undefined], seen);
      continue;
    }
    ctx.carried.tokens.add(linked);
    takeToken(ctx, linked);
  }
}

/** The site's own styles `values` name, and those `ids` are, that the site lacks: each comes as the variation has it. */
function carryMissingStyles(ctx: Ctx, values: unknown[], ids: Iterable<string> = []) {
  for (const ref of new Set([...tokenRefs(ctx, values), ...ids])) {
    if (ctx.picked.has(ref) || ctx.carried.tokens.has(ref)) continue;
    if (!tokenEntry(ctx.source.tokens, ref).custom || tokenEntry(ctx.next.tokens, ref).custom) continue;
    ctx.carried.tokens.add(ref);
    takeToken(ctx, ref);
  }
}

/**
 * Every style values name, at any depth: a link (a colour's, a text style's font), or a variable CSS text reads
 * (`color-mix(in srgb, var(--so-color-brand) 40%, white)`).
 */
function tokenRefs(ctx: Pick<Ctx, 'vars'>, values: unknown[]): Set<string> {
  const out = new Set<string>();
  const walk = (v: unknown) => {
    if (typeof v === 'string') {
      // As CSS reads it: the function's name in any case, with or without a fallback (as literalTokenUses finds them).
      for (const m of v.matchAll(CSS_VAR_RE)) {
        const target = ctx.vars.get(m[1]);
        if (target) out.add(target.id);
      }
      return;
    }
    if (Array.isArray(v)) return v.forEach(walk);
    if (!record(v)) return;
    if (typeof v.token === 'string') out.add(v.token);
    Object.values(v).forEach(walk);
  };
  values.forEach(walk);
  return out;
}

/** A variable CSS text reads, by its name: `var(--so-color-brand)`, `VAR(--so-color-brand, red)`. */
const CSS_VAR_RE = /var\(\s*(--[A-Za-z0-9_-]+)\s*[,)]/gi;

/**
 * The project fonts (uploaded font files) the variation's style `id` names that the site has no family of: their
 * library records come with it. One the site has the same family of is used as it is.
 */
function takeFonts(ctx: Ctx, id: string) {
  const { source, next } = ctx;
  // Only a font or a text style names fonts: a colour called `red` is never the Red font.
  const group = ctx.groups.get(id);
  if (group !== 'font' && group !== 'text') return;
  // Its value as the variation shows it, a theme default from the release it was made with included: a font's stack,
  // or a text style's family (never its other metrics, `uppercase` naming no font).
  const value = ctx.shown.get(id);
  const names = new Set<string>();
  const stack: unknown = group === 'text' && record(value) ? (value as Record<string, unknown>).family : value;
  if (typeof stack === 'string')
    for (const e of fontStackEntries(stack)) if (!isGenericEntry(e)) names.add(stackEntryName(e).toLowerCase());
  if (!names.size) return;
  // By face: a family the site has may lack the weight, style or characters a picked style uses.
  const faceKey = (a: AssetRecord) =>
    `${a.font?.family.toLowerCase()}|${a.font?.weight}|${a.font?.style}|${a.fontSource?.unicodeRange ?? ''}`;
  const have = new Set<string>();
  for (const family of projectFontFamilies(next)) {
    if (!names.has(family.family.toLowerCase())) continue;
    // The site's own faces of it are used as they are: their files must be there all the same.
    for (const face of family.faces) {
      have.add(faceKey(face));
      ctx.used.add(face.id);
    }
  }
  for (const family of projectFontFamilies(source)) {
    if (!names.has(family.family.toLowerCase())) continue;
    for (const face of family.faces) if (!have.has(faceKey(face))) takeAsset(ctx, face.id);
  }
}

/**
 * The sections `ids` of page `pageId` as the variation has them, each in place of the site's section of the same ID,
 * or, new, beside the nearest section the variation has before or after it that the site has too. Returns each
 * section's name and the nodes brought for it.
 */
function takeSections(ctx: Ctx, pageId: string, ids: ReadonlySet<string>): Item[] {
  const { source, next, from } = ctx;
  const src = own(source.pages, pageId);
  if (!src) fail(`${quoted(from)} has no such page.`);
  const dest = own(next.pages, pageId);
  if (!dest) fail(`${quoted(pageName(src))} isn’t a page of this site. Pick the whole page to bring its sections with it.`);
  const page: PageDoc = (next.pages[pageId] = { ...dest, nodes: { ...dest.nodes }, rootIds: [...dest.rootIds] });
  const order = src.rootIds.filter((id) => ids.has(id));
  for (const id of ids)
    if (!src.rootIds.includes(id) || !own(src.nodes, id)) fail(`That section isn’t on ${quoted(pageName(src))} in ${quoted(from)} now.`);
  // The site's own copies of the sections go first, so what comes back in their place is never taken for a clash.
  for (const id of order) if (page.rootIds.includes(id)) for (const n of subtreeIds(page, id)) delete page.nodes[n];
  const brought: Item[] = [];
  for (const id of order) {
    const inside = subtreeIds(src, id);
    const label = sectionName(src.nodes[id], source);
    for (const n of inside)
      if (own(page.nodes, n))
        fail(
          `${quoted(label)} can’t be brought on its own: part of it is in another section of ${quoted(pageName(page))} here. Pick the whole page instead.`
        );
    const nodes = inside.map((n) => (page.nodes[n] = clone(src.nodes[n])));
    brought.push({ label, nodes });
    if (page.rootIds.includes(id)) continue;
    // After the nearest section before it in the variation that this page has, else before the nearest after it, else
    // at its place in the variation as far as this page goes.
    const i = src.rootIds.indexOf(id);
    const prev = src.rootIds
      .slice(0, i)
      .reverse()
      .find((b) => page.rootIds.includes(b));
    const following = prev === undefined ? src.rootIds.slice(i + 1).find((b) => page.rootIds.includes(b)) : undefined;
    const at =
      prev !== undefined
        ? page.rootIds.indexOf(prev) + 1
        : following !== undefined
          ? page.rootIds.indexOf(following)
          : Math.min(i, page.rootIds.length);
    page.rootIds.splice(at, 0, id);
  }
  return brought;
}

/** A section's name as the author knows it: its own name, else its component's, else its kind. */
function sectionName(node: GraphNode, s: ProjectState): string {
  const named = (node as { name?: unknown }).name;
  if (typeof named === 'string' && named.trim()) return named.trim();
  if (node.kind === 'instance') return own(s.components, node.definitionId)?.name ?? 'Section';
  return 'Section';
}

/**
 * What the brought nodes need that the site lacks: the components they place (and those place or import), the media
 * they show or link to, and the site's own styles they use; refused when the site lacks a page, collection or entry
 * they link to, or has a component or medium of the same ID but different.
 */
function bringNeeds(ctx: Ctx, { label: item, nodes, extra = [], assets = [] }: Item) {
  const { source, from } = ctx;
  ctx.item = item;
  const defs = new Set<string>();
  const queue: string[] = [];
  const place = (id: string) => {
    if (!defs.has(id)) {
      defs.add(id);
      queue.push(id);
    }
  };
  const visit: GraphNode[] = [...nodes];
  for (const n of nodes) if (n.kind === 'instance') place(n.definitionId);
  while (queue.length) {
    const id = queue.shift()!;
    const def = own(source.components, id);
    if (!def) fail(`${quoted(item)} uses a component ${quoted(from)} doesn’t have, so it can’t be brought.`);
    for (const n of Object.values(def.tree?.nodes ?? {})) {
      visit.push(n);
      if (n.kind === 'instance') place(n.definitionId);
    }
    if (def.kind === 'code') for (const other of Object.keys(source.components)) if (codeImports(source, def, other)) place(other);
  }
  // A component's own settings name media and styles too: its properties' starting values and its variants' styles.
  const settings: unknown[] = [...extra];
  for (const id of defs) {
    const def = own(source.components, id)!;
    takeComponent(ctx, def);
    settings.push(def.properties, def.variantAxes);
    // A code component's own CSS reads styles by their variables too.
    if (def.kind === 'code' && typeof def.source === 'string') settings.push(def.source);
    definitionIconTokens(source, def, (assetId) => takeAsset(ctx, assetId));
  }
  for (const id of assets) takeAsset(ctx, id);
  // The style presets the brought elements link (#5388), with what their styles use.
  for (const n of visit) for (const id of linkedIds(n)) settings.push(takePreset(ctx, id)?.styles);

  for (const n of visit) {
    walkRefs(ctx, n);
    iconTokenPlaces(n, (assetId) => takeAsset(ctx, assetId), source);
  }
  for (const v of settings) walkRefs(ctx, v);
  // Styles of the site's own the brought content names that the site lacks.
  carryMissingStyles(ctx, [...visit, ...settings]);
}

/** Component `def` of the variation, in the site: added when it lacks it, refused when it has it but different. */
function takeComponent(ctx: Ctx, def: ComponentDefinition) {
  const here = own(ctx.next.components, def.id);
  if (here) {
    if (sameValue(here, def)) return;
    fail(
      `${quoted(ctx.item ?? ctx.from)} uses the ${quoted(def.name)} component, which is different in ${quoted(ctx.from)} and here. Apply the whole design instead, or make the component the same in both first.`
    );
  }
  // Its code is a file of the project: never one another component of the site has its code in already.
  const file = defFile(def).toLowerCase();
  const holder = Object.values(ctx.next.components).find((d) => defFile(d).toLowerCase() === file);
  if (holder)
    fail(
      `${quoted(ctx.item ?? ctx.from)} uses the ${quoted(def.name)} component, whose code here is the ${quoted(holder.name)} component’s file. Apply the whole design instead.`
    );
  ctx.next.components[def.id] = clone(def);
  ctx.carried.components.add(def.id);
  // A theme component comes with its pin (#5407): the release it came from and the hash a theme update tells a
  // changed copy by. From the site's own theme, or one that names the release of the component's own theme it came from
  // (#5352), which means the same in any project and keeps that release for it; any other pin means nothing here.
  const entry = own(ctx.source.themeLock?.components ?? {}, def.id);
  const pin =
    entry && (ctx.source.site.themeId === ctx.next.site.themeId || (entry.theme !== undefined && entry.theme === def.provenance?.pack))
      ? entry
      : undefined;
  if (pin && !own(ctx.next.themeLock.components, def.id))
    ctx.next.themeLock = { ...ctx.next.themeLock, components: { ...ctx.next.themeLock.components, [def.id]: clone(pin) } };
}

/**
 * Style preset `id` of the variation, in the site: added when it lacks it, refused when it has it but different, or has
 * another preset of its name. Nothing when the variation lacks it too: the check of the site as a whole says so.
 */
function takePreset(ctx: Ctx, id: string): StylePreset | undefined {
  const src = presetById(ctx.source.tokens, id);
  if (!src) return undefined;
  const here = presetById(ctx.next.tokens, id);
  if (here) {
    if (sameValue(here, src)) return src;
    fail(
      `${quoted(ctx.item ?? ctx.from)} uses the style preset ${quoted(src.name)}, which is different in ${quoted(ctx.from)} and here. Apply the whole design instead, or make the preset the same in both first.`
    );
  }
  const name = src.name.trim().toLocaleLowerCase();
  const other = Object.values(sitePresets(ctx.next.tokens)).find((p) => p?.name?.trim().toLocaleLowerCase() === name);
  if (other)
    fail(
      `${quoted(ctx.item ?? ctx.from)} uses the style preset ${quoted(src.name)}, and this site has another preset of that name. Rename one first.`
    );
  if (Object.keys(sitePresets(ctx.next.tokens)).length >= MAX_STYLE_PRESETS)
    fail(
      `${quoted(ctx.item ?? ctx.from)} uses the style preset ${quoted(src.name)}, and this site has the most style presets it can keep (${MAX_STYLE_PRESETS}). Remove one first.`
    );
  ctx.next.tokens.stylePresets = { ...sitePresets(ctx.next.tokens), [id]: clone(src) };
  ctx.carried.presets.add(id);
  return src;
}

/** Library item `id` of the variation, in the site: added when it lacks it, refused when it has it as another file. */
function takeAsset(ctx: Ctx, id: string) {
  const src = own(ctx.source.assets.assets, id);
  // Not the variation's either: the check of the site as a whole says what is missing.
  if (!src) return;
  ctx.used.add(id);
  const here = own(ctx.next.assets.assets, id);
  if (here) {
    if (here.file === src.file && here.hash === src.hash) return;
    fail(
      `${quoted(ctx.item ?? ctx.from)} uses ${quoted(src.name)} from the media library, which is a different file here than in ${quoted(ctx.from)}.`
    );
  }
  const copy: AssetRecord = clone(src);
  ctx.next.assets = { ...ctx.next.assets, assets: { ...ctx.next.assets.assets, [id]: copy } };
  ctx.carried.assets.add(id);
}

/**
 * The media, pages, collections and entries `v` names (a node, or settings), each the site must have. A link to a
 * section is checked by the session, on the pages as they render (missingSectionLinks).
 */
function walkRefs(ctx: Ctx, v: unknown) {
  const { source, next } = ctx;
  const item = quoted(ctx.item ?? ctx.from);
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!record(v)) return;
    const o = v;
    if (typeof o.assetId === 'string') takeAsset(ctx, o.assetId);
    if (isDocumentLink(o)) takeAsset(ctx, o.target);
    if (o.type === 'page' && typeof o.target === 'string' && !own(next.pages, o.target)) {
      const title = own(source.pages, o.target);
      fail(
        `${item} links to ${title ? `the ${quoted(pageName(title))} page` : 'a page'}, which this site doesn’t have. Pick that page too.`
      );
    }
    if (o.type === 'collection' && typeof o.target === 'string' && !own(next.collections ?? {}, o.target))
      fail(`${item} links to a collection this site doesn’t have, so it can’t be brought on its own. Apply the whole design instead.`);
    if (o.type === 'entry' && typeof o.target === 'string' && !findEntry(next, o.target))
      fail(`${item} links to an entry this site doesn’t have, so it can’t be brought on its own. Apply the whole design instead.`);
    Object.values(o).forEach(walk);
  };
  walk(v);
}
