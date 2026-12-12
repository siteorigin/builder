/** Which designs Welcome shows (WelcomeDesigns), apart from the DOM, so a unit test drives it. */
import type { Design } from '../lib/design-gallery';

/** A kind of site a design is for, as its kit says. */
type SiteKind = Design['kit']['siteTypes'][number];

/** A design Welcome shows, with the kind of site its card says it is for. */
export interface ShownDesign {
  design: Design;
  kind: SiteKind | undefined;
}

/** Whether `a` sorts before `b`, element by element. */
const earlier = (a: readonly number[], b: readonly number[]) => {
  const k = a.findIndex((v, i) => v !== b[i]);
  return k >= 0 && a[k] < b[k];
};

const NONE: ReadonlySet<string> = new Set();

/**
 * Up to `max` of `designs` (in the Themes view's Featured order, useWelcomeDesigns): first the designs the catalogue
 * features (`featured`, by key), in its curated order, as many as there is room for (#5566); then the rest chosen for
 * the range of sites on offer, one at a time: the next is a design for a kind of site no card has said yet, from the
 * theme with the fewest cards so far (the first in Featured order among equals, which leads with the higher rated
 * themes), its first such design. A short row so shows as many kinds of site, from as many themes, as it has room for,
 * and no theme gets a second card while another with something new to show has none. Once every kind on offer has
 * been said, the kinds start over. Each card says the kind it was chosen for.
 */
export function acrossThemes(designs: readonly Design[], max: number, featured: ReadonlySet<string> = NONE): ShownDesign[] {
  const out: ShownDesign[] = [];
  const kinds = new Set<SiteKind>();
  const unsaid = (d: Design) => d.kit.siteTypes.find((k) => !kinds.has(k));
  const take = (design: Design, kind: SiteKind | undefined) => {
    const said = kind ?? design.kit.siteTypes[0];
    if (said) kinds.add(said);
    out.push({ design, kind: said });
  };
  const curated = designs.filter((d) => featured.has(d.key)).slice(0, Math.max(0, max));
  for (const d of curated) take(d, unsaid(d));
  const taken = new Set(curated.map((d) => d.key));
  // The themes in the order of what is left, not of the featured cards already shown: a theme featured first doesn't
  // lead the rest too, where a higher rated one would.
  const byTheme = new Map<string, Design[]>();
  for (const d of designs) if (!taken.has(d.key)) byTheme.set(d.theme.id, [...(byTheme.get(d.theme.id) ?? []), d]);
  const themeIds = [...byTheme.keys()];
  const queues = themeIds.map((id) => byTheme.get(id)!);
  // A theme a featured card came from has had its turn.
  const picks = themeIds.map((id) => curated.filter((d) => d.theme.id === id).length);
  while (out.length < max && queues.some((q) => q.length > 0)) {
    // The best candidate: one saying a new kind first, then the theme with fewest cards, then Featured order.
    let best: { q: number; i: number; kind: SiteKind | undefined; key: number[] } | null = null;
    queues.forEach((queue, q) =>
      queue.forEach((d, i) => {
        const kind = unsaid(d);
        const key = [kind === undefined ? 1 : 0, picks[q], q, i];
        if (!best || earlier(key, best.key)) best = { q, i, kind, key };
      })
    );
    const chosen = best as { q: number; i: number; kind: SiteKind | undefined } | null;
    if (!chosen) break;
    if (chosen.kind === undefined && kinds.size > 0) {
      kinds.clear();
      continue;
    }
    const [design] = queues[chosen.q].splice(chosen.i, 1);
    picks[chosen.q] += 1;
    take(design, chosen.kind);
  }
  return out;
}
