/**
 * Which branch made each change Choose changes lists (#5437): with the design both branches started from (`base`),
 * every difference between the site on the canvas (`destination`) and a variation (`source`) is the variation's own
 * change, one made only on the canvas's branch since, or one made on both. Pure, and worked out from the designs alone.
 */
import { DESIGN_DOMAINS, type DesignDiff, type SectionChange } from '@shared/design-diff';
import type { VariationSide, VariationSides } from '@shared/variation-adopt';
import type { PageDoc, TokensDoc } from '@shared/types';
import { diffDesign, keptDarkColours, type DesignSide } from './design-diff';
import { sameValue } from './restore';
import { subtreeIds } from './tree';

/** `source`'s changes, `destination`'s, or both, as one side. A change neither made (a style that resolves otherwise) is the variation's, as a comparison without a base takes it. */
const sideOf = (source: boolean, destination: boolean): VariationSide =>
  source && destination ? 'both' : destination ? 'destination' : 'source';

/** The IDs of the styles a diff changes, in either palette. */
const tokenIds = (diff: DesignDiff) => new Set(DESIGN_DOMAINS.flatMap((d) => diff.tokens[d].map((t) => t.id)));

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * What a styles document says of style `id` itself: its own definition, its override and, with `dark`, its dark colour.
 * Two sides can resolve a style alike and still set it otherwise (one links it to another of the same value), and
 * taking it takes what the document says: its dark colour only from a variation that shows a dark palette.
 */
function entry(t: TokensDoc | null, id: string, dark: boolean) {
  const custom = Array.isArray(t?.custom) ? t.custom.find((d) => d.id === id) : undefined;
  const of = (r: unknown) => (record(r) && Object.hasOwn(r, id) ? r[id] : undefined);
  return { custom, override: of(t?.overrides), dark: dark ? of(t?.darkOverrides) : undefined };
}

/** Whether a side's styles document defines style `id` as one of the site's own. */
const defines = (side: DesignSide, id: string) => Array.isArray(side.tokens?.custom) && side.tokens.custom.some((d) => d.id === id);

/** The site's redirects from `route` on a side, as the website keeps them (a folder's address in any case). */
const redirectsAt = (side: DesignSide, route: string) => {
  const folded = route.endsWith('/') ? route.toLowerCase() : route;
  return (side.site?.redirects ?? []).filter((r) => (r.from.endsWith('/') ? r.from.toLowerCase() : r.from) === folded);
};

/** Whether a side shows visitors a dark palette. */
const darkOn = (side: DesignSide) => side.tokens?.colorSchemeMode === 'system' || side.tokens?.colorSchemeMode === 'toggle';

/** A section that changed inside, was added or was removed: one only moved among the others keeps what it holds. */
const touched = (s: SectionChange) => s.change !== 'moved' || s.edits > 0 || s.components.length > 0;

/** The sections a diff changes, by page and section. */
function sectionKeys(diff: DesignDiff): Set<string> {
  const out = new Set<string>();
  for (const p of diff.pages) for (const s of p.sections) if (touched(s)) out.add(`${p.id}\n${s.id}`);
  return out;
}

/** A page as a pick takes it whole: its translation review is settled where it lands, so never counts. */
const settled = (p: PageDoc | undefined) => (p ? { ...p, translationReview: undefined } : null);
const own = <T>(r: Readonly<Record<string, T>>, id: string) => (Object.hasOwn(r, id) ? r[id] : undefined);

/**
 * Which branch made each change of `diff`, the comparison of `destination` with `source`: its styles by ID (one tick
 * takes a style's light and dark colours together), the palettes, and its pages and their sections by ID. A page
 * counts as changed on a side when anything of it differs from the base there, its settings included, since a page
 * ticked whole takes all of it.
 */
export function variationSides(base: DesignSide, source: DesignSide, destination: DesignSide, diff: DesignDiff): VariationSides {
  const bySource = diffDesign(base, source);
  const byDestination = diffDesign(base, destination);
  const tokens: VariationSides['tokens'] = {};
  const withDark = darkOn(source);
  // A style taken from a variation that doesn't define it, where the site does, goes with its dark colour too.
  const takesDark = (id: string) => withDark || (!defines(source, id) && defines(destination, id));
  // What a side changed of each style, as taking it takes it: its light value as shown, and its dark colour as kept
  // (followed through its links, whichever palettes the side shows) only where that goes with it.
  const darkBase = keptDarkColours(base);
  const changed = (by: DesignDiff, side: DesignSide) => {
    const out = new Set(DESIGN_DOMAINS.flatMap((d) => by.tokens[d].filter((t) => t.scheme !== 'dark').map((t) => t.id)));
    const dark = keptDarkColours(side);
    for (const id of new Set([...darkBase.keys(), ...dark.keys()]))
      if (takesDark(id) && !sameValue(darkBase.get(id), dark.get(id))) out.add(id);
    return out;
  };
  const tokensS = changed(bySource, source);
  const tokensD = changed(byDestination, destination);
  const set = (side: DesignSide, id: string) => !sameValue(entry(base.tokens, id, takesDark(id)), entry(side.tokens, id, takesDark(id)));
  for (const id of tokenIds(diff)) tokens[id] = sideOf(tokensS.has(id) || set(source, id), tokensD.has(id) || set(destination, id));
  // Ticking the palettes turns a dark palette on here with the variation's whole dark palette, so then one changed while
  // it was off counts too, on either side. Otherwise the site keeps its own dark colours, and only the mode counts.
  const copiesDark = withDark && !darkOn(destination);
  const dark = (side: DesignSide) => copiesDark && !sameValue(base.tokens?.darkOverrides ?? {}, side.tokens?.darkOverrides ?? {});
  const palettes = (by: DesignDiff, side: DesignSide) => !!by.colorScheme || dark(side);
  const sectionsS = sectionKeys(bySource);
  const sectionsD = sectionKeys(byDestination);
  const pageChanged = (side: DesignSide, id: string) => !sameValue(settled(own(base.pages, id)), settled(own(side.pages, id)));
  // A published page taken that moves here, or is published here where the site has none or a draft, takes over an old
  // address the site keeps working there (page-place.ts placePage; a draft leaves it working): one the canvas
  // redirected since counts as its change too.
  const draft = (p: PageDoc) => p.draft === true && p.id !== destination.site?.homePageId;
  const redirected = (id: string) => {
    const doc = own(source.pages, id);
    if (!doc || typeof doc.route !== 'string') return false;
    const was = own(destination.pages, id);
    const takes = !draft(doc) && (!was || draft(was) || was.route !== doc.route);
    return takes && !sameValue(redirectsAt(base, doc.route), redirectsAt(destination, doc.route));
  };
  // A section taken brings every element the variation has in it: one the canvas changed or removed since, wherever
  // it was in the design both started from (another section, before the variation moved it), counts as its change too.
  const elementsChanged = (pageId: string, sectionId: string) => {
    const from = own(source.pages, pageId);
    const was = own(base.pages, pageId);
    const now = own(destination.pages, pageId);
    if (!from || !was) return false;
    return subtreeIds(from, sectionId).some(
      (id) => Object.hasOwn(was.nodes, id) && !sameValue(was.nodes[id], now && Object.hasOwn(now.nodes, id) ? now.nodes[id] : undefined)
    );
  };
  const pages: VariationSides['pages'] = {};
  for (const p of diff.pages) {
    const sections: Record<string, VariationSide> = {};
    for (const s of p.sections) {
      const key = `${p.id}\n${s.id}`;
      sections[s.id] = sideOf(sectionsS.has(key), sectionsD.has(key) || elementsChanged(p.id, s.id));
    }
    pages[p.id] = { side: sideOf(pageChanged(source, p.id), pageChanged(destination, p.id) || redirected(p.id)), sections };
  }
  return {
    tokens,
    ...(diff.colorScheme ? { colorScheme: sideOf(palettes(bySource, source), palettes(byDestination, destination)) } : {}),
    pages
  };
}
