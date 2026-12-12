/**
 * What the Inspector says of a placed component that is not a page's alone (#2147): where else its shared design
 * shows, so a placement on one page never reads as page-only, and what to do with one that has no settings to fill in.
 */
import type { ComponentDefinition, OwnerRef, ProjectState } from '@shared/types';
import { placesOf } from '@engine/tree';
import { dependentsOf } from '@engine/definitions';
import { hasStorefront, templateKindOf } from '@engine/storefront-templates';
import { siteEntries } from '@shared/collections';
import { archivePages } from '@shared/archives';
import { pagesShowing } from '@shared/page-shell';
import type { SlotOverview } from './slot-overview';
import { eachStateDay } from '@generator/collection-query';

/** Names in a list: "Home", "Home and About", "Home, About and Contact", "Home, About, Contact and 2 more". */
function listed(names: string[]): string {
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
