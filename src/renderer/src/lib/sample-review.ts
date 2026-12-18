/**
 * The starter's sample contact details the published website still shows (sampleContactMatches), as Project health
 * and the Export dialog both review them: one warning for each detail not kept on purpose (`keptSamples`, which the
 * store's keepSamples remembers with the workspace). Project health counts them with the
 * project's own findings, so the status bar never says "No problems" over a detail the Export dialog asks about.
 */
import type { Diagnostic, ProjectSnapshot } from '@shared/api';
import type { OwnerRef, ProjectState } from '@shared/types';
import type { SampleContactKind } from '@shared/sample-contact';
import { isSampleFinding, samplePlace } from '@pipeline/sample-content';
import { expiredHeaderNotices } from '@generator/checks';
import { isDraftPage } from '@engine/published-state';
import { todayDate } from '@shared/dates';
import { sameSurroundings, sampleContactMatches, sampleScan, type ContentField, type SampleContactGroup } from '@shared/find-content';
import { breadcrumb } from '@shared/breadcrumb';
import { treeFor } from '@shared/model';
import { walkTimed } from '@shared/perf-walks';
import { applyHealthRules, healthRulesOf, isRuleOff } from '@shared/health-rules';
import { eachStateDay } from '@generator/collection-query';

/**
 * "Contact", "Contact and the shared footer": where a sample detail is, by page or shared part, in reading order.
 * `brief` counts more than two pages ("3 pages and the shared footer"), for a place that lists them itself.
 */
export function placesOf(fields: ContentField[], brief = false): string {
  const names = [...new Set(fields.map((f) => (f.owner.kind === 'shell' ? `the shared ${f.owner.id}` : f.where)))];
  // Pages are counted by which they are, not their titles: two may share one.
  const pages = new Set(fields.filter((f) => f.owner.kind !== 'shell').map((f) => `${f.owner.kind}:${'id' in f.owner ? f.owner.id : ''}`));
  const shared = names.filter((n) => n.startsWith('the shared '));
  // Counted, too, when two pages share a title, which naming them would say as one.
  const pageNames = names.filter((n) => !n.startsWith('the shared '));
  const said = (brief && pages.size > 2) || pages.size > pageNames.length ? [`${pages.size} pages`, ...shared] : names;
  return said.length < 2 ? (said[0] ?? '') : `${said.slice(0, -1).join(', ')} and ${said[said.length - 1]}`;
}

/**
 * "2 places on Contact and the shared footer", "Site settings", or both: where a sample detail is on the website.
 * `brief` counts more than two pages, for the Publish dialog, which lists them as it opens (#5946).
 */
export function sampleWhere(g: SampleContactGroup, brief = false): string {
  const shown = g.matches.length
    ? `${g.matches.length === 1 ? '1 place' : `${g.matches.length} places`} on ${placesOf(
        g.matches.map((m) => m.field),
        brief
      )}`
    : '';
  const site = g.identity ? 'Site settings, under Published by' : '';
  return shown && site ? `${shown}, and in ${site}` : shown || `in ${site}`;
}

/**
 * The sample detail a Project health warning is about, by its group's key (SampleContactGroup.key), from its place:
 * `sample:email` for the catalogue's sample address, `sample:email:hello@harbourplumbing.example` for the kit's own.
 */
export function sampleKeyOf(d: Diagnostic): string | null {
  const key = d.code === 'SAMPLE_CONTACT' && d.site?.startsWith('sample:') ? d.site.slice('sample:'.length) : '';
  const kind = key.split(':')[0] as SampleContactKind;
  return kind === 'email' || kind === 'phone' || kind === 'address' ? key : null;
}

/** One Project health warning for each sample detail the website shows that is not kept on purpose. */
export function sampleDiagnostics(groups: readonly SampleContactGroup[], kept: readonly string[]): Diagnostic[] {
  return groups
    .filter((g) => !kept.includes(g.value))
    .map((g) => ({
      severity: 'warning',
      code: 'SAMPLE_CONTACT',
      message: g.starter
        ? `${g.label}: links still send visitors to ${g.value}, which came with the starter (${sampleWhere(g)}), so they reach no one. Point them at your own, or keep it if it is meant to be there.`
        : `${g.label}: ${g.value} came with the starter and is still on the website (${sampleWhere(g)}), so visitors who use it reach no one. Replace it with your own, or keep it if it is meant to be there.`,
      site: `sample:${g.key}`
    }));
}

const groupsByState = eachStateDay<SampleContactGroup[]>();
/** The scan carried from each state to the next, so an edit reads again only the pages it changed. */
const scan = sampleScan();

/**
 * The sample contact details still to replace, by value, as an export's result lists them: none kept on purpose, and
 * none at all once the project turned the check off in Project health (#4553), as the export dialog leaves them out.
 */
export function unkeptSampleValues(state: ProjectState, kept: readonly string[]): string[] {
  if (isRuleOff(state.manifest, 'SAMPLE_CONTACT')) return [];
  return sampleGroups(state).flatMap((g) => (kept.includes(g.value) ? [] : [g.value]));
}

/**
 * The sample details the website shows, worked out once for each state (states are never changed once made). A
 * project the scan cannot read (a page edited by hand into a shape it does not have, which Project health reports, or
 * a read-only project of a newer version) has none listed: the review is advice, and never takes the editor down.
 */
export function sampleGroups(state: ProjectState): SampleContactGroup[] {
  return groupsByState(state, () => {
    try {
      return walkTimed('sampleContacts', () => sampleContactMatches(state, scan));
    } catch {
      return [];
    }
  });
}

const NONE: Diagnostic[] = [];

/**
 * The header notices shown past their end date, as last worked out: the state and the day they were worked out for. They
 * read the shared header, the components, the collections and which pages are published in which language, never a
 * page's own content, so a state that differs from that one only in the content of pages (sameSurroundings), on the
 * same day, has the very same notices. The state is held weakly, so a project closed is not kept for them.
 */
let ended: { state?: WeakRef<ProjectState>; today?: string; out: Diagnostic[] } = { out: NONE };
function endedNotices(state: ProjectState, today: string): Diagnostic[] {
  const prev = ended.state?.deref();
  const same = !!prev && ended.today === today && sameSurroundings(prev, state);
  ended = {
    state: new WeakRef(state),
    today,
    out: same ? ended.out : walkTimed('headerNotices', () => expiredHeaderNotices(state, today))
  };
  return ended.out;
}
let last: { state?: ProjectState; diagnostics?: readonly Diagnostic[]; kept?: readonly string[]; today?: string; out: Diagnostic[] } = {
  out: NONE
};

/**
 * Whether the website has never gone out: never exported from this computer (no export baseline, nor the addresses an
 * export records) and never published to a host or a Git repository. Unknown (no project) counts as gone out.
 */
export function neverPublished(snap: Pick<ProjectSnapshot, 'state' | 'publishStatus' | 'unexported'> | null | undefined): boolean {
  const publish = snap?.publishStatus;
  return (
    !!snap &&
    !snap.state.published &&
    snap.unexported === undefined &&
    (publish?.state ?? 'never') === 'never' &&
    (publish?.hostTarget?.state ?? 'never') === 'never'
  );
}

/**
 * What the status bar sets apart from its warnings, in neutral ink, as "Review before publishing" (#3763): the
 * placeholders a starter came with, which a brand-new site shows on purpose, so it never opens under warning triangles.
 * That is its sample content (isSampleFinding), and while the website has never gone out, its sample contact details
 * (SAMPLE_CONTACT) and the empty Home page of a site with no other page visitors can open, as a new Blank site is.
 * Once the website is out they are warnings again, as is a page left empty beside others. Project health and Publish
 * list each of them as they always have.
 */
export function reviewBeforePublishing(d: Diagnostic, state: ProjectState | undefined, unpublished: boolean): boolean {
  if (isSampleFinding(d)) return true;
  if (d.severity !== 'warning' || !unpublished || !state) return false;
  if (d.code === 'SAMPLE_CONTACT') return true;
  if (d.code !== 'PAGE_EMPTY' || d.owner?.kind !== 'page' || d.owner.id !== state.site.homePageId) return false;
  return state.site.pageOrder.every(
    (id) => id === state.site.homePageId || !Object.hasOwn(state.pages, id) || isDraftPage(state, state.pages[id])
  );
}

/**
 * What the website would still include of the starter's, in a sentence, from what is set apart to review before publishing
 * (`review`) and the count of its sample content: its placeholders, an empty Home page, or both. Said from what was
 * found, so a new Blank site, whose only finding is its empty Home page, is never said to show placeholders. '' when
 * there is nothing of the kind.
 */
export function visitorsWouldSee(review: readonly Diagnostic[], samples: number): string {
  const emptyHome = review.some((d) => d.code === 'PAGE_EMPTY');
  const placeholders = samples > 0 || review.some((d) => d.code !== 'PAGE_EMPTY');
  if (placeholders && emptyHome)
    return 'Your home page is still empty, and the website would still include some of the starter’s placeholders.';
  if (placeholders) return 'The website would still include some of the starter’s placeholders.';
  return emptyHome ? 'Your home page is still empty.' : '';
}

/**
 * The status bar's tallies from Project health's findings (#3763): its warnings, leaving out what it sets apart as
 * review before publishing, and whether there is any of that to review.
 */
export function statusTallies(
  diagnostics: readonly Diagnostic[],
  snap: Pick<ProjectSnapshot, 'state' | 'publishStatus' | 'unexported'> | null | undefined
): { warnings: number; review: boolean } {
  const unpublished = neverPublished(snap);
  let warnings = 0;
  let review = false;
  for (const d of diagnostics) {
    if (reviewBeforePublishing(d, snap?.state, unpublished)) review = true;
    else if (d.severity === 'warning') warnings++;
  }
  return { warnings, review };
}

/**
 * Project health's warnings split the way the status bar counts them (#4080): the warnings it shows, and the findings
 * it sets apart as review before publishing, which Project health lists as a group of their own rather than counting
 * them with the warnings. `statusTallies` counts the first list.
 */
export function splitWarnings(
  diagnostics: readonly Diagnostic[],
  snap: Pick<ProjectSnapshot, 'state' | 'publishStatus' | 'unexported'> | null | undefined
): { warnings: Diagnostic[]; review: Diagnostic[] } {
  const unpublished = neverPublished(snap);
  const warnings: Diagnostic[] = [];
  const review: Diagnostic[] = [];
  for (const d of diagnostics) {
    if (d.severity !== 'warning') continue;
    (reviewBeforePublishing(d, snap?.state, unpublished) ? review : warnings).push(d);
  }
  return { warnings, review };
}

/**
 * Everything Project health lists and the status bar counts: the project's own findings, the header notices shown past
 * their end date on this computer's today (#2136), then the sample details not kept on purpose. The same list (the very
 * same array) while the project, its findings, the day and the kept details are, so a store selector reading it is
 * stable, and an editor left open overnight finds a notice that ended yesterday.
 */
export function healthDiagnostics(
  state: ProjectState | undefined,
  diagnostics: readonly Diagnostic[] | undefined,
  kept: readonly string[],
  today = todayDate()
): Diagnostic[] {
  if (last.state === state && last.diagnostics === diagnostics && last.kept === kept && last.today === today) return last.out;
  const notices = state ? endedNotices(state, today) : NONE;
  const samples = state ? sampleDiagnostics(sampleGroups(state), kept) : NONE;
  const all =
    samples.length || notices.length
      ? [...(diagnostics ?? NONE), ...notices, ...samples]
      : ((diagnostics as Diagnostic[] | undefined) ?? NONE);
  // As the project's own Project health rules have them (#4553): a check turned off is gone, one changed is at its level.
  const out = state ? applyHealthRules(all, healthRulesOf(state.manifest)) : all;
  last = { state, diagnostics, kept, today, out };
  return out;
}

/** One piece of sample content as Project health lists it: what holds it, within its section, and what it still shows. */
export interface SampleItem {
  d: Diagnostic;
  /** "Eyebrow", "Card 1 → Title", "Heading"; a placement inside the section is named first ("Text → Heading"). */
  what: string;
  /** The words, or the photo's name, it still shows; empty for nothing to quote. */
  words: string;
  /** What else of the same sample a list item written over in part still shows, kept with it (#6851); empty for nothing. */
  also: ReadonlyArray<{ label: string; words: string }>;
  /** For a sample photo, its ID in the library; null for words. */
  photo: string | null;
}

/** A section of a page (its top-level element, as Layers names it), or a page's own settings, with its sample content. */
export interface SampleSection {
  key: string;
  /** Null where the place has no sections (Site settings). */
  name: string | null;
  items: SampleItem[];
}

/** Where on the website sample content is: a page, the shared header or footer, another layout, a collection's own entries, or Site settings. */
export interface SampleArea {
  key: string;
  kind: 'page' | 'header' | 'footer' | 'other' | 'collection' | 'site';
  /** "Home page", "Shared footer", "Articles", "Site settings". */
  name: string;
  /** A page's or a collection's address, where another place has the same name: what tells the two apart. */
  where?: string;
  sections: SampleSection[];
  count: number;
}

const TREE_OWNERS = new Set(['page', 'shell', 'template', 'archive']);

/**
 * A name Layers gives a placement ("Process steps “What happens after you get in touch”"): its kind, and the words that
 * tell it apart, or null when one of `words` already says them (in full, or as the name cuts them short), so they are
 * read once.
 */
export function splitQuotedName(name: string, words: readonly string[]): { kind: string; words: string | null } {
  const m = /^(.*?)\s*“(.*)”$/.exec(name);
  if (!m) return { kind: name, words: null };
  const quoted = m[2];
  const stem = quoted.replace(/…$/, '');
  const said = words.some((w) => w === quoted || (stem !== quoted && w.startsWith(stem)));
  return { kind: m[1], words: said ? null : quoted };
}

/**
 * The sample content Project health lists (isSampleFinding), by where it is on the website, in the site's order: each
 * page in the Pages order, the shared header and footer, any other layout, the starter's entries by collection (apart from
 * their layout), then Site settings. Within a place, by section in the order the page shows them, then the page's own
 * Search & sharing settings. Each item is named in short (Diagnostic.sample), or, for one without a short name, by its
 * message.
 */
export function sampleInventory(state: ProjectState, diagnostics: readonly Diagnostic[]): SampleArea[] {
  type Built = { area: SampleArea; rank: number; sections: Map<string, { section: SampleSection; rank: number }> };
  const areas = new Map<string, Built>();
  let seen = 0;
  for (const d of diagnostics) {
    if (!isSampleFinding(d)) continue;
    seen++;
    const o = d.owner;
    const page = o?.kind === 'page' && Object.hasOwn(state.pages, o.id) ? state.pages[o.id] : null;
    // An entry of the starter's is listed with the others of its collection, never as a place of its own (#6443).
    const at = samplePlace(d);
    const collection =
      at?.kind === 'entry' && Object.hasOwn(state.collections ?? {}, at.collectionId) ? state.collections[at.collectionId] : null;
    const key = !o ? 'site' : collection ? `collection:${collection.settings.id}` : `${o.kind}:${o.id}`;
    let built = areas.get(key);
    if (!built) {
      const kind: SampleArea['kind'] = !o
        ? 'site'
        : page
          ? 'page'
          : o.kind === 'shell'
            ? o.id === 'footer'
              ? 'footer'
              : 'header'
            : collection
              ? 'collection'
              : 'other';
      const order = page ? state.site.pageOrder.indexOf(page.id) : -1;
      const name = !o
        ? 'Site settings'
        : page
          ? `${page.title} page`
          : kind === 'header'
            ? 'Shared header'
            : kind === 'footer'
              ? 'Shared footer'
              : collection
                ? collection.settings.name
                : d.message.includes(': ')
                  ? d.message.slice(0, d.message.indexOf(': '))
                  : 'Elsewhere';
      const rank =
        kind === 'page'
          ? order < 0
            ? 1e5
            : order
          : kind === 'header'
            ? 2e5
            : kind === 'footer'
              ? 2e5 + 1
              : kind === 'other'
                ? 3e5 + seen
                : kind === 'collection'
                  ? 4e5 + seen
                  : 5e5;
      const where = page?.route ?? collection?.settings.route;
      built = { area: { key, kind, name, ...(where ? { where } : {}), sections: [], count: 0 }, rank, sections: new Map() };
      areas.set(key, built);
    }
    // The section: the element at the top of the page that holds it.
    let sKey = '';
    let sName: string | null = null;
    let sRank = 1e6;
    let what = d.sample?.what ?? d.message;
    const tree = o && d.nodeId && TREE_OWNERS.has(o.kind) ? treeFor(state, o as OwnerRef) : null;
    if (o && d.nodeId && tree && Object.hasOwn(tree.nodes, d.nodeId)) {
      const crumbs = breadcrumb(state, { owner: o as OwnerRef, instancePath: [], nodeId: d.nodeId });
      const top = crumbs[1];
      if (top?.ref) {
        sKey = top.ref.nodeId;
        sName = top.label;
        sRank = tree.rootIds.indexOf(sKey);
        if (sRank < 0) sRank = 1e5;
        // A placement inside the section names itself first: its fields' names are its own.
        if (d.sample && samplePlace(d)?.kind === 'prop' && d.nodeId !== sKey) {
          // Its own words are not said again in its name ("Product facts → Heading" over “Details”).
          const own = splitQuotedName(crumbs[crumbs.length - 1].label, d.sample.words ? [d.sample.words] : []);
          what = `${own.words ? `${own.kind} “${own.words}”` : own.kind} → ${d.sample.what}`;
        }
      }
    } else if (page) {
      sKey = 'settings';
      sName = 'Search & sharing';
    }
    let section = built.sections.get(sKey);
    if (!section) {
      section = { section: { key: sKey || `none:${built.sections.size}`, name: sName, items: [] }, rank: sRank };
      built.sections.set(sKey, section);
    }
    section.section.items.push({ d, what, words: d.sample?.words ?? '', also: d.sample?.also ?? [], photo: d.sample?.photo ?? null });
    built.area.count++;
  }
  // Only a page that shares its name with another place says its address.
  const named = new Map<string, number>();
  for (const b of areas.values()) named.set(b.area.name, (named.get(b.area.name) ?? 0) + 1);
  return [...areas.values()]
    .sort((a, b) => a.rank - b.rank)
    .map(({ area: { where, ...b }, ...rest }) => ({ area: { ...b, ...(where && named.get(b.name)! > 1 ? { where } : {}) }, ...rest }))
    .map((b) => ({
      ...b.area,
      sections: [...b.sections.values()].sort((x, y) => x.rank - y.rank).map((x) => ({ ...x.section, items: byListItem(x.section.items) }))
    }));
}

/**
 * A section's items with each list item's fields together, in the order its first field came: a step's title,
 * description and picture read one after another, never the titles, then the descriptions, then the pictures.
 */
function byListItem(items: SampleItem[]): SampleItem[] {
  const first = new Map<string, number>();
  const keyed = items.map((it, i) => {
    const at = samplePlace(it.d);
    const k = at?.kind === 'prop' && at.itemId ? `${at.nodeId}\u0000${at.prop}\u0000${at.itemId}` : `#${i}`;
    if (!first.has(k)) first.set(k, i);
    return { it, i, k };
  });
  return keyed.sort((a, b) => (first.get(a.k) ?? a.i) - (first.get(b.k) ?? b.i) || a.i - b.i).map((x) => x.it);
}
