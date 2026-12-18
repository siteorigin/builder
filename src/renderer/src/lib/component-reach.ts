/**
 * What the Inspector says of a placed component that is not a page's alone (#2147): where else its shared design
 * shows, so a placement on one page never reads as page-only, and what to do with one that has no settings to fill in.
 */
import type { ComponentDefinition, InstanceNode, OwnerRef, ProjectState, ResponsiveStyles, StyleScope } from '@shared/types';
import { styleScopeKey } from '@shared/types';
import { instancesOf, placesOf } from '@engine/tree';
import { axesOf, selectedVariants } from '@shared/variants';
import { SPACING_PAIRS } from '@shared/styles';
import { SCOPE_LABELS, SCREEN_SIZES, type ScreenSize } from '@shared/responsive-scopes';
import { dependentsOf } from '@engine/definitions';
import { hasStorefront, templateKindOf } from '@engine/storefront-templates';
import { siteEntries } from '@shared/collections';
import { archivePages } from '@shared/archives';
import { pagesShowing } from '@shared/page-shell';
import type { SlotOverview } from './slot-overview';
import { eachStateDay } from '@generator/collection-query';

/** Names in a list: "Home", "Home and About", "Home, About and Contact", "Home, About, Contact and 2 more". */
export function listed(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  const shown = names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more`] : names;
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Every placement of a design placed more than once, as a sentence names them: "both placements" for two, "all 3
 * placements" from three on, capitalised when it opens the sentence (`lead`). Shared, so the mode band, the
 * Inspector's scope line and the edit dialogs never count "all 2".
 */
export const everyPlacement = (n: number, lead = false) =>
  n === 2 ? `${lead ? 'Both' : 'both'} placements` : `${lead ? 'All' : 'all'} ${n} placements`;

/** The same count where an action's words leave "placements" out: "Switch both and edit", "Switch all 3 to a copy…". */
export const everyCount = (n: number) => (n === 2 ? 'both' : `all ${n}`);

/** One option of one of a component's choices, as the Style section styles it (component-contract's StyleTarget). */
type Look = { axis: string; variant: string };

/**
 * How many of a component's placements show one option of a choice (#6873): those that chose it, and those that never
 * chose on that choice while it is the one placements start on. A choice a placement takes from a property of the
 * design it sits in is not counted, since what it shows differs from one placement of that design to the next.
 */
export function placementsShowing(st: ProjectState, def: Pick<ComponentDefinition, 'id' | 'variantAxes'>, look: Look): number {
  return instancesOf(st, def.id).filter((p) => selectedVariants(def, p.node.variants)[look.axis] === look.variant).length;
}

/**
 * The placements that take a choice from a property or the UI state of the design they sit in: any of them may show
 * any of its options, so they are counted apart, as "maybe", never as showing none.
 */
export function placementsChoosing(st: ProjectState, def: Pick<ComponentDefinition, 'id' | 'variantAxes'>, axis: string): number {
  return instancesOf(st, def.id).filter((p) => typeof selectedVariants(def, p.node.variants)[axis] !== 'string').length;
}

/** How many placements show a look (`showing`), how many may (`maybe`), out of all of them (`of`). */
export function lookReach(st: ProjectState, def: Pick<ComponentDefinition, 'id' | 'variantAxes'>, look: Look) {
  return {
    showing: placementsShowing(st, def, look),
    maybe: placementsChoosing(st, def, look.axis),
    of: instancesOf(st, def.id).length
  };
}

/**
 * An option's name where the author reads which look is styled: "Ink", or "Default spacing" when another choice has an
 * option of the same name, so two Defaults never read as one.
 */
export function lookName(def: Pick<ComponentDefinition, 'variantAxes'>, look: Look): string {
  const axes = axesOf(def);
  const axis = axes.find(([id]) => id === look.axis)?.[1];
  const label = axis?.options[look.variant]?.label ?? look.variant;
  const shared = axes.some(
    ([id, a]) => id !== look.axis && Object.values(a.options).some((o) => o.label.trim().toLowerCase() === label.trim().toLowerCase())
  );
  return shared && axis ? `${label} ${axis.label.toLowerCase()}` : label;
}

/**
 * The placements a look's style changes reach, as a phrase after "reach": "1 of 2 placements", "both placements",
 * "1 placement", "no placement yet", or with placements a property chooses for, "1 of 3 placements, and maybe 1 more".
 */
export function placementsReached(showing: number, of: number, maybe = 0): string {
  const outOf = (n: number) => `${n}\u00a0of\u00a0${of} placements`;
  if (maybe) return showing ? `${outOf(showing)}, and maybe ${maybe}\u00a0more` : `maybe ${outOf(maybe)}`;
  if (!showing) return 'no placement yet';
  if (showing === of) return of === 1 ? '1 placement' : everyPlacement(of);
  return outOf(showing);
}

/**
 * The placements a style change to one property misses (#6873), as the row under the property says it: the options
 * that override it (`who`), the placements they do it on (`on`), whether that is the whole story, every size of each
 * with no placement keeping its own and none uncertain (`whole`), and the row's words (`text`).
 */
export type KeptOn = { who: string[]; on: string; whole: boolean; text: string };

/**
 * Who a style change to one node of a design reaches in fact (#6873), property by property, at the size being edited.
 * Among the placements the change is for (those showing `look`, or every placement for the base design), a placement
 * misses it where its own changes set the property, or where a later choice's option it shows does: at every size, or
 * only at the sizes that option sets it at. Each placement is named by the option that wins at every size, the latest
 * one, else by the options that set it at some sizes. A placement whose later choice a property makes may miss it
 * too, and is counted apart as "maybe" with what is known kept. Where a property chooses the look itself for some
 * placements, the words never call the known ones all of them ("the only", "both"). Interaction states and container
 * widths are left out, rather than guessed at.
 */
export function styleKeptOn(
  st: ProjectState,
  def: ComponentDefinition,
  nodeId: string,
  look: Look | null
): ((prop: string, scope: StyleScope) => KeptOn | undefined) | undefined {
  const axes = axesOf(def);
  const later = axes.slice(look ? axes.findIndex(([axis]) => axis === look.axis) + 1 : 0);
  const places = instancesOf(st, def.id).map((p) => ({ node: p.node as InstanceNode, chosen: selectedVariants(def, p.node.variants) }));
  const reached = look ? places.filter((p) => p.chosen[look.axis] === look.variant) : places;
  if (!reached.length) return undefined;
  const isRoot = nodeId === def.tree?.rootIds[0];
  const ownParts = (n: InstanceNode) =>
    Object.keys(n.overrides ?? {}).filter((pid) => (pid === 'root' ? isRoot : def.parts?.[pid]?.nodeId === nodeId));
  const unsureOfLook = look ? places.some((p) => typeof p.chosen[look.axis] !== 'string') : false;
  const where = look ? `${lookName(def, look)} placement` : 'placement';
  const on = (n: number) =>
    unsureOfLook
      ? `${n} ${where}${n === 1 ? '' : 's'}`
      : n < reached.length
        ? `${n}\u00a0of\u00a0${reached.length} ${where}s`
        : reached.length === 1
          ? `the only ${where}`
          : `${reached.length === 2 ? 'both' : `all ${reached.length}`} ${where}s`;
  return (prop, scope) => {
    const pair = Object.entries(SPACING_PAIRS).find(([, sides]) => (sides as readonly string[]).includes(prop))?.[0];
    // Where a layer sets the property: 'all' for every size (or the size being edited), else the screen sizes it sets it at.
    const setsIn = (styles: ResponsiveStyles | undefined): 'all' | ScreenSize[] | null => {
      const has = (key: StyleScope) => {
        const at = styles?.[styleScopeKey(key)];
        return at?.[prop] !== undefined || (!!pair && at?.[pair] !== undefined);
      };
      if (has('base') || (scope !== 'base' && has(scope))) return 'all';
      if (scope !== 'base') return null;
      const sizes = SCREEN_SIZES.filter((size) => has(size));
      return sizes.length ? sizes : null;
    };
    const names = new Set<string>();
    const sizes = new Set<ScreenSize>();
    let byOption = 0;
    let byOwn = 0;
    let partly = 0;
    let maybe = 0;
    for (const p of reached) {
      let ownAll = false;
      const ownSizes: ScreenSize[] = [];
      for (const pid of ownParts(p.node)) {
        const w = setsIn(p.node.overrides?.[pid]);
        if (w === 'all') ownAll = true;
        else if (w) ownSizes.push(...w);
      }
      if (ownAll) {
        byOwn++;
        continue;
      }
      let allBy = '';
      const partBy: string[] = [];
      const partSizes: ScreenSize[] = [];
      for (const [axis, a] of later) {
        const v = p.chosen[axis];
        if (typeof v !== 'string') continue;
        const w = setsIn(a.options[v]?.styles?.[nodeId]);
        if (!w) continue;
        const name = lookName(def, { axis, variant: v });
        if (w === 'all') allBy = name;
        else {
          partBy.push(name);
          partSizes.push(...w);
        }
      }
      if (allBy) {
        byOption++;
        names.add(allBy);
      } else if (partBy.length || ownSizes.length) {
        partly++;
        if (partBy.length) {
          byOption++;
          partBy.forEach((name) => names.add(name));
        } else byOwn++;
        [...partSizes, ...ownSizes].forEach((size) => sizes.add(size));
      } else if (
        later.some(([axis, a]) => typeof p.chosen[axis] !== 'string' && Object.values(a.options).some((o) => setsIn(o.styles?.[nodeId])))
      )
        maybe++;
    }
    const kept = byOption + byOwn;
    const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
    if (!kept)
      return maybe
        ? { who: [], on: '', whole: false, text: `An option a property chooses may override this on ${plural(maybe, where)}` }
        : undefined;
    const who = [...names];
    const whoText = who.length > 1 ? `${who.slice(0, -1).join(', ')} and ${who[who.length - 1]}` : (who[0] ?? '');
    const keeps = (n: number) => (n === 1 ? 'keeps its own value' : 'keep their own value');
    const sizeWords = [...sizes].map((size) => SCOPE_LABELS[size].toLowerCase());
    const atSizes = `at ${sizeWords.length > 1 ? `${sizeWords.slice(0, -1).join(', ')} and ${sizeWords[sizeWords.length - 1]} sizes` : `${sizeWords[0]} size`}`;
    const ownText = (lead: boolean) => {
      const placements = on(byOwn);
      return `${lead ? placements[0].toUpperCase() + placements.slice(1) : byOwn} ${keeps(byOwn)}`;
    };
    const text = `${byOption ? `${whoText} ${who.length > 1 ? 'override' : 'overrides'} this on ${on(byOption)}` : ownText(true)}${
      byOption && byOwn ? `, and ${ownText(false)}` : ''
    }${partly === kept ? `, ${atSizes} only` : partly ? `, on ${partly} of them ${atSizes} only` : ''}${maybe ? `, and maybe ${maybe}\u00a0more` : ''}`;
    return { who, on: on(byOption), whole: !byOwn && !partly && !maybe, text };
  };
}

/** The pages each collection's layouts show on, by collection ID: its entries' own pages, and its archive pages. Each worked out once a state, when first asked for. */
const layoutPages = eachStateDay<{ template?: Map<string, string[]>; archive?: Map<string, string[]> }>();
/** The addresses of the pages a collection's entry layout (`template`) or archive layout (`archive`) shows on. */
function layoutRoutes(st: ProjectState, owner: OwnerRef): string[] {
  const known = layoutPages(st, () => ({}));
  const kind = owner.kind === 'template' ? 'template' : 'archive';
  let byCollection = known[kind];
  if (!byCollection) {
    byCollection = known[kind] = new Map();
    const add = (id: string, route: string) => {
      const list = byCollection!.get(id);
      if (list) list.push(route);
      else byCollection!.set(id, [route]);
    };
    if (kind === 'template') for (const e of siteEntries(st)) add(e.collection.settings.id, e.route);
    else for (const a of archivePages(st)) add(a.collectionId, a.route);
  }
  return byCollection.get(owner.id) ?? [];
}

/** Whether a collection's entry or archive layout shows on any page of the site. */
export const layoutShows = (st: ProjectState, owner: OwnerRef): boolean => layoutRoutes(st, owner).length > 0;

/** What a list of places says of a collection's layout it reaches: "the Blog entries", "the Blog archive". */
function layoutTitle(st: ProjectState, owner: OwnerRef): string {
  const name = Object.hasOwn(st.collections ?? {}, owner.id) ? st.collections[owner.id].settings?.name : undefined;
  const named = (typeof name === 'string' && name.trim()) || owner.id;
  return owner.kind === 'template' ? `the ${named} entries` : `the ${named} archive`;
}

/**
 * Where a shared header or footer shows (#4159): every page unless some page hides it, and then the pages that show it
 * (a page's Header & footer setting), with each collection's entries and archive, which always have the shared parts.
 */
export function shellReach(st: ProjectState, part: string) {
  const shown = pagesShowing(st, part as 'header' | 'footer');
  const everyPage = shown.length === st.site.pageOrder.filter((id) => Object.hasOwn(st.pages, id)).length;
  const routes: string[] = [];
  const layouts = new Map<string, string>();
  if (!everyPage)
    for (const id of Object.keys(st.collections ?? {}))
      for (const kind of ['template', 'archive'] as const) {
        const reached = layoutRoutes(st, { kind, id });
        routes.push(...reached);
        if (reached.length) layouts.set(`${kind}:${id}`, layoutTitle(st, { kind, id }));
      }
  return { everyPage, pages: shown.map((p) => p.id), routes, layouts };
}

/** The pages a shared part shows on, named, for a line that says where it is placed. */
export function shellTitles(st: ProjectState, part: string): { everyPage: boolean; titles: string[] } {
  const r = shellReach(st, part);
  return { everyPage: r.everyPage, titles: [...r.pages.map((id) => st.pages[id]?.title ?? 'a page'), ...r.layouts.values()] };
}

/**
 * How far a component reaches: its placements, and the pages they show on. A placement in a shared part shows on
 * every page (or, when a page hides that part, on the pages that show it); one in a collection's entry layout on each of its entries' pages, and one in its archive layout on each
 * of its archive pages; one inside another component wherever that component is placed, followed all the way out.
 * `titles` names each page, and each collection layout once ("the Blog entries"), rather than each of its many pages.
 */
export function reachOf(st: ProjectState, places: ReturnType<typeof placesOf>) {
  const pages = new Set<string>();
  const routes = new Set<string>();
  const layouts = new Map<string, string>();
  let everyPage = false;
  const seen = new Set<string>();
  const walk = (list: ReturnType<typeof placesOf>) => {
    for (const p of list) {
      if (p.owner.kind === 'page') pages.add(p.owner.id);
      else if (p.owner.kind === 'shell') {
        const r = shellReach(st, p.owner.id);
        if (r.everyPage) everyPage = true;
        else {
          for (const id of r.pages) pages.add(id);
          for (const route of r.routes) routes.add(route);
          for (const [k, v] of r.layouts) layouts.set(k, v);
        }
      } else if (p.owner.kind === 'template' || p.owner.kind === 'archive') {
        const reached = layoutRoutes(st, p.owner);
        for (const r of reached) routes.add(r);
        if (reached.length) layouts.set(`${p.owner.kind}:${p.owner.id}`, layoutTitle(st, p.owner));
      } else if (!seen.has(p.owner.id)) {
        seen.add(p.owner.id);
        walk(placesOf(st, p.owner.id));
      }
    }
  };
  walk(places);
  const placements = places.reduce((n, p) => n + p.nodeIds.length, 0);
  // How many times it actually shows: a placement inside a component shows once for each time that one does, and one
  // in a collection's layout once on each page that layout makes. Each component's count is worked out once; one that
  // holds itself (only a hand edit can make one) counts once where it comes round again.
  const counted = new Map<string, number>();
  const inside = new Set<string>();
  const showsOf = (id: string): number => {
    const known = counted.get(id);
    if (known !== undefined) return known;
    if (inside.has(id)) return 1;
    inside.add(id);
    const n = shows(placesOf(st, id), true);
    inside.delete(id);
    counted.set(id, n);
    return n;
  };
  // A shared part shows once on every page, which "every page" says; with a page hiding it, once on each page showing it.
  const shellCount = (part: string) => {
    const r = shellReach(st, part);
    return r.everyPage ? 1 : r.pages.length + r.routes.length;
  };
  const once = (owner: OwnerRef, nested: boolean) =>
    owner.kind === 'component'
      ? showsOf(owner.id)
      : owner.kind === 'template' || owner.kind === 'archive'
        ? layoutRoutes(st, owner).length
        : owner.kind === 'shell' && nested
          ? shellCount(owner.id)
          : 1;
  const shows = (list: ReturnType<typeof placesOf>, nested = false): number =>
    list.reduce((n, p) => n + p.nodeIds.length * once(p.owner, nested), 0);
  const appears = shows(places);
  // When nesting makes it show more often than it is placed, say how often, so a wide reach is never unexplained.
  const times = !everyPage && appears > placements ? `, shown ${appears} times` : '';
  const count = pages.size + routes.size;
  const where = everyPage ? 'shown on every page' : count ? `on ${plural(count, 'page')}` : 'on no page yet';
  const titles = [...[...pages].map((id) => st.pages[id]?.title ?? 'a page'), ...layouts.values()];
  return {
    placements,
    appears,
    pages: count,
    titles,
    everyPage,
    text: placements ? `${plural(placements, 'placement')}${times} ${where}` : 'Not placed anywhere yet'
  };
}

/**
 * How far a change to a component's design reaches, as the chat's scope chip says it after the component's name
 * (#3471): "5 placements on 3 pages", "every page" for one in the shared header or footer, "1 placement, shown 2 times
 * on 2 pages" when nesting or a collection's layout shows it more often than it is placed, "every product page" for a
 * storefront template (shown without being placed, as the studio's band says), "needed by code" for one placed nowhere
 * that code uses, and "not placed anywhere yet".
 */
export function componentReachText(st: ProjectState, definitionId: string): string {
  // The chat asks on every render: each state's answer is worked out once.
  const known = reachTexts(st, () => new Map<string, string>());
  let text = known.get(definitionId);
  if (text === undefined) {
    const r = reachOf(st, placesOf(st, definitionId));
    // Only while the site has its storefront: disconnected, the store's pages aren't made.
    const template = r.everyPage || r.placements || !hasStorefront(st.site) ? null : templateKindOf(st, definitionId);
    text = r.everyPage
      ? 'every page'
      : r.placements
        ? r.text
        : template
          ? `every ${template} page`
          : dependentsOf(st, definitionId).length
            ? 'needed by code'
            : 'not placed anywhere yet';
    known.set(definitionId, text);
  }
  return text;
}
const reachTexts = eachStateDay<Map<string, string>>();

/**
 * What Edit everywhere would change for a component: the places it is used (a theme design's uses inside the theme's
 * own designs stay on the original when it is copied, so they are left out), how many placements that is, and whether
 * the edit reaches past this one placement (`wide`): more than one placement, or one in a shared part or inside a
 * component shown more than once. The Edit component dialog and the Inspector's Content note say the same thing.
 */
export function editReach(state: ProjectState, def: ComponentDefinition) {
  const theme = def.owner !== 'project';
  const all = placesOf(state, def.id);
  const places = all.filter((p) => !(theme && p.owner.kind === 'component' && state.components[p.owner.id]?.owner !== 'project'));
  const countOf = (list: typeof places) => list.reduce((n, p) => n + p.nodeIds.length, 0);
  const count = countOf(places);
  const reach = reachOf(state, places);
  const wide = count > 1 || reach.everyPage || reach.pages > 1 || reach.appears > 1;
  return { places, count, staying: countOf(all) - count, reach, wide };
}

/** The two things the Content note needs of editReach. */
export const placementReach = (r: ReturnType<typeof editReach>) => ({ placements: r.count, wide: r.wide });

/** What the Inspector's scope line says of a design placed on more than one place: its name, and its reach. */
export interface SharedReach {
  /** "Shared component." for the project's own, "Theme design." for one from the theme. */
  title: string;
  /** "Used on 3 pages: Home, About and Contact. Edit everywhere changes every one." */
  text: string;
}

/**
 * Where a component placed on a page is used, when Edit everywhere would change more than that one placement:
 * "Used on 3 pages: Home, About and Contact." Null for a single placement, a code component (which has no Edit
 * everywhere), and a placement anywhere but a page, whose own scope line already says who it reaches. A theme design's
 * uses inside the theme's own designs stay on the original when Edit everywhere copies it, so they are not counted, as
 * the Edit component dialog counts them. Two placements on one page are two placements, on one page.
 */
export function sharedReach(state: ProjectState, def: ComponentDefinition, owner: OwnerRef): SharedReach | null {
  if (owner.kind !== 'page' || def.kind !== 'managed') return null;
  const theme = def.owner !== 'project';
  const places = placesOf(state, def.id).filter(
    (p) => !(theme && p.owner.kind === 'component' && state.components[p.owner.id]?.owner !== 'project')
  );
  const uses = places.reduce((n, p) => n + p.nodeIds.length, 0);
  if (uses < 2) return null;
  const names = places.map((p) =>
    p.owner.kind === 'shell' ? `the shared ${p.label.toLowerCase()}` : p.owner.kind === 'component' ? `inside ${p.label}` : p.label
  );
  const onPages = places.every((p) => p.owner.kind === 'page');
  const used = onPages && places.length === uses ? `Used on ${uses} pages: ${listed(names)}.` : `${uses} placements, on ${listed(names)}.`;
  return theme
    ? { title: 'Theme design.', text: `${used} Edit everywhere makes your own copy and changes every one.` }
    : { title: 'Shared component.', text: `${used} Edit everywhere changes every one.` };
}

/**
 * What an empty Content section says of a placement with no settings of its own. A slot with room is filled from
 * Slots, and a full one lists what it holds there. A design with neither is changed everywhere or made unique, from the
 * placement's menu, never by adding elements "inside" it, which Insert would put beside it instead. `locked`: the design
 * can't be changed from here (read-only, Content mode, a live session's guest), so it only says where the content is.
 * `placements` and `wide` are the design's reach (editReach): a design placed only here is changed here alone, and
 * making a copy of it would change nothing more (#3166). A code component's copy is still offered: it is how its
 * source becomes the project's own to edit.
 */
type EmptyContentArgs = {
  noun: string;
  slots: SlotOverview[];
  managed: boolean;
  canMakeUnique: boolean;
  locked: boolean;
  placements: number;
  wide: boolean;
};

/** Which actions an empty Content section's note points at (and the Inspector shows as buttons beside it); none when Slots is the place to go. */
export function emptyContentWays({ slots, managed, canMakeUnique, locked, placements }: EmptyContentArgs): {
  everywhere: boolean;
  unique: boolean;
} {
  const none = { everywhere: false, unique: false };
  if (locked) return none;
  if (slots.some((s) => !s.closed && !s.damaged)) return none;
  if (slots.some((s) => !s.damaged && s.children.length && s.max !== undefined && s.count >= s.max)) return none;
  return { everywhere: managed, unique: canMakeUnique && (placements > 1 || !managed) };
}

export function emptyContentNote(args: EmptyContentArgs): string {
  const { noun, slots, managed, locked, wide } = args;
  const none = `This ${noun} has no settings of its own`;
  if (slots.some((s) => !s.closed && !s.damaged))
    return locked ? `${none}. What it holds is listed in Slots.` : `${none}. Add elements inside it with Add in Slots.`;
  if (slots.some((s) => !s.damaged && s.children.length && s.max !== undefined && s.count >= s.max))
    return `${none}, and its slots are full. What they hold is listed in Slots.`;
  const w = emptyContentWays(args);
  const ways = [
    w.everywhere && (wide ? 'Edit everywhere… to change it wherever it appears' : 'Edit everywhere… to change its design'),
    w.unique && 'Make unique… to change a copy for this placement alone'
  ].filter(Boolean);
  if (!ways.length) return managed ? `${none}: its content is part of its design.` : `${none}.`;
  return `${none}: its content is part of its design. Choose ${ways.join(', or ')}.`;
}
