/**
 * Sample content the published site still shows (#1640), for Project health to name: a placed component's defaults its
 * design marks as sample content (shared/sample-defaults.ts), a basic element's words as it was inserted
 * (shared/element-stubs.ts), the starter's own copy (in its sections' fields and in its own text and buttons, on its
 * pages and in its collections' layouts, #6939) and photos, and each collection entry its kit made that still holds any
 * of what the kit wrote (shared/starter-entries.ts, #6443, #6931). Each finding leads to the field, element or entry that holds it,
 * and the author can keep one as it is: that value at that place (or that entry) stops being named, and nothing else does
 * (withoutKeptSamples). Only what the published site shows counts: drafts, values a list's collection fills
 * in, words the site leaves out (a button with nowhere to go, text a section shows only in another
 * state), and fields only code reads, whose markup decides, are left out. The sample contact details and images not
 * chosen yet are reviewed elsewhere, so none of these names them.
 */
import type {
  Collection,
  ComponentDefinition,
  EntryDoc,
  GraphNode,
  InstanceNode,
  NodeTree,
  OwnerRef,
  ProjectState,
  PropSchema
} from '@shared/types';
import { isBinding } from '@shared/types';
import {
  archiveLayout,
  codePartsHidden,
  entryArticle,
  hiddenInTree,
  renderedContentKnown,
  shownWords,
  treeParents,
  type RenderedContent,
  type Visit
} from '@generator/checks';
import type { LoopPlace } from '@generator/collection-loops';
import { prepareLoops } from '@generator/prepare-loops';
import { tableOccurrencesIn } from '@generator/table-content';
import { teaserFields } from '@shared/page-teasers';
import { resolveLink } from '@generator/index';
import { kitStarterCopy, type StarterAsset } from '@catalogue/starters';
import { findTheme, listThemes } from '@catalogue/index';
import { sampleAssetId } from '@engine/theme-content';
import { rendersAsShipped } from '@engine/shipped-copy';
import { ELEMENT_STUBS } from '@shared/element-stubs';
import { holdsSampleContact } from '@shared/sample-contact';
import { richTextToPlain, toRichText } from '@shared/richtext';
import { stableHash } from '@shared/ids';
import { allTrees } from '@engine/tree';
import { entryKeptFiles } from '@engine/published-files';
import { archivePages } from '@shared/archives';
import { collectionHasBody, entryNoun, hasDetailPages, inSentence, isDraftEntry, orderedEntries, siteEntries } from '@shared/collections';
import {
  customField,
  type EntryPiece,
  isStarterEntry,
  isUntouchedStarterEntry,
  type OwnEntryField,
  ownPieces,
  shownPieces,
  shownValue,
  starterPieces
} from '@shared/starter-entries';
import { showsPart } from '@shared/page-shell';
import { pageProtected } from '@shared/route-protection';
import { isBackgroundPath } from '@engine/image-uses';
import type { Diagnostic, SampleNaming } from './validate';
import type { EntryFieldPlace, SampleEntryField } from '@shared/api';
import type { CheckedTree, Keeper } from '@engine/validation-cache';
import { cellWords } from '@shared/table-cells';
import { samplePricesOf } from '@shared/sample-prices';
import { COPYRIGHT_PROP, TAGLINE_PROP, fillSiteName } from '@shared/site-name';

/**
 * The codes of these findings: a design's sample default, an element's first words, the Business starter's copy and
 * photos, a sample photo's description left on a picture of the author's, a price the AI made up as a placeholder, and
 * an entry of the starter's collections, as the starter made it or with some of that left.
 */
export const SAMPLE_CODES: ReadonlySet<string> = new Set([
  'SAMPLE_DEFAULT',
  'SAMPLE_ELEMENT_STUB',
  'SAMPLE_STARTER_COPY',
  'SAMPLE_STARTER_PHOTO',
  'SAMPLE_STARTER_ALT',
  'SAMPLE_PRICE',
  'SAMPLE_STARTER_ENTRY'
]);

export const isSampleFinding = (d: Pick<Diagnostic, 'code'>) => SAMPLE_CODES.has(d.code);

/** Where a finding is fixed: a placement's field (a list item's, or an object's), an element, a site or page setting, or an entry. */
export type SamplePlace =
  | { kind: 'prop'; nodeId: string; prop: string; itemId?: string; field?: string }
  | { kind: 'element'; nodeId: string }
  | { kind: 'site'; field: 'description' | 'socialImage' }
  | { kind: 'pageSeo'; pageId: string; field: 'description' | 'socialImage' }
  | { kind: 'entry'; collectionId: string; entryId: string };

/** JSON with object keys in order, so two values that differ only in key order are written the same. */
const stableJson = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x
  ) ?? 'null';

const same = (a: unknown, b: unknown) => stableJson(a) === stableJson(b);

/**
 * A finding's `site`: where it is, and the value found there. Keeping a finding keeps that value at that place: another
 * sample there, or the same words somewhere else, is named again.
 */
const siteOf = (at: SamplePlace, value: unknown) => JSON.stringify({ ...at, value: stableHash(stableJson(value)) });

/** Where a finding of these is fixed, read back from its `site`; null for any other finding. */
export function samplePlace(d: Pick<Diagnostic, 'code' | 'site'>): SamplePlace | null {
  if (!isSampleFinding(d) || !d.site) return null;
  try {
    const { value: _value, ...at } = JSON.parse(d.site) as SamplePlace & { value?: string };
    void _value;
    return typeof at?.kind === 'string' ? at : null;
  } catch {
    return null;
  }
}

/** What keeping a finding remembers (LocalWorkspaceState.keptSampleContent): its code, owner, and place with its value. */
export const keptSampleKey = (d: Pick<Diagnostic, 'code' | 'owner' | 'site'>) =>
  `${d.code}|${d.owner?.kind ?? ''}:${d.owner?.id ?? ''}|@${d.site ?? ''}`;

/** A node of one document, as the Component showcase's placements are remembered (LocalWorkspaceState.sampleFixtures). */
const fixtureKey = (owner: { kind: string; id: string }, nodeId: string) => `${owner.kind}:${owner.id}:${nodeId}`;

/**
 * Every node the project has now, as the Component showcase remembers what it placed on purpose: its sections show
 * their designs' defaults and the starter photos so they can be tried out, so none of them is named. A section added
 * to it later, or a page duplicated from it, is the author's own, and is checked.
 */
export function sampleFixtures(state: ProjectState): string[] {
  return allTrees(state).flatMap((t) => Object.keys(t.tree.nodes).map((id) => fixtureKey(t.owner, id)));
}

/**
 * `diagnostics` without the sample findings the author kept as they are, nor those about the showcase's own placements.
 * A sample photo's description on a picture of the author's is named on those too: the showcase never puts one there
 * (its bundled photos are described by their own words), so the author did, by replacing or relinking the photo.
 */
export function withoutKeptSamples(diagnostics: Diagnostic[], kept: ReadonlySet<string>, fixtures: ReadonlySet<string>): Diagnostic[] {
  if (!kept.size && !fixtures.size) return diagnostics;
  // A price the AI made up is named there too: the showcase never writes one.
  const fixture = (d: Diagnostic) =>
    d.code !== 'SAMPLE_STARTER_ALT' && d.code !== 'SAMPLE_PRICE' && !!d.owner && !!d.nodeId && fixtures.has(fixtureKey(d.owner, d.nodeId));
  const left = diagnostics.filter((d) => !isSampleFinding(d) || !(kept.has(keptSampleKey(d)) || fixture(d)));
  return left.length === diagnostics.length ? diagnostics : left;
}

/** The words a value shows: its text, or a rich text's. */
function wordsOf(v: unknown): string {
  if (typeof v === 'string') return v;
  if (!Array.isArray(v)) return '';
  try {
    return richTextToPlain(toRichText(v));
  } catch {
    return '';
  }
}

/** Words quoted for a message, cut short. */
function quoted(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return `“${line.length > 60 ? `${line.slice(0, 57).trimEnd()}…` : line}”`;
}

/** The words a short name (Diagnostic.sample) carries: all of them, on one line, for Project health to show in full on request. */
const shortWords = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** A short name for a finding: what holds it, the words it shows, and for a photo, its ID in the library. */
const naming = (what: string, words?: string, photo?: string): SampleNaming => ({
  what,
  ...(words?.trim() ? { words: shortWords(words) } : {}),
  ...(photo ? { photo } : {})
});

/** Names as a sentence lists them: "Scope", "Scope and Best for", "Scope, Best for and Timescale". */
const listed = (names: readonly string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] ?? '');

/** "Hero’s", "Contact details’". */
const whose = (name: string) => (/s$/i.test(name.trim()) ? `${name}’` : `${name}’s`);

/** "Heading" from "heading". */
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const own = <T>(map: Record<string, T> | undefined, k: string | undefined): T | undefined =>
  map && k !== undefined && Object.hasOwn(map, k) ? map[k] : undefined;

// ---------------------------------------------------------------------------
// The Business starter's copy
// ---------------------------------------------------------------------------
// The same words reach a page in other ways too: a page starter fills in some of them, and some are a section's own
// defaults the starter gives again (the team, a hero's eyebrow). Wherever they came from they are sample text, which is
// what a finding calls them.

/** The site's name in the starter's copy as it is read: replaced by the names the site may have had. */
const NAME = 'Starter-Site-Name-9d41';

/**
 * The starter's copy, each value as stableJson writes it: by the section and property it is written in
 * (`component|property|field`), and by the property alone (`property|field`), which still knows the words once their
 * section changes design (a swap carries them over).
 */
interface CopyLookup {
  fields: Map<string, string[]>;
  byProp: Map<string, string[]>;
  /** The words of the text and of the buttons it writes as elements of its own (elementWords), `{siteName}` for the site's name. */
  elements: Record<'text' | 'link', ReadonlySet<string>>;
  descriptions: string[];
  /**
   * The shared footer's copyright lines that add the kit's sample words to the holder (#6243), such as "© {year}
   * {siteName}. Interior design for homes and small workplaces in Millbrook.", with `{siteName}` for the holder.
   */
  copyright: string[];
  /** The site's description the kit writes, its name as NAME: a footer tagline that says it follows it. */
  siteDescription: string;
}

/**
 * Values of the shared header and footer that are the site's own (its name, its menus, the copyright line), not sample
 * copy: a copyright line with the kit's sample words after its holder is looked up on its own (CopyLookup.copyright).
 */
const OWN_VALUES: Record<string, readonly string[]> = {
  'shell.header': ['siteName', 'links'],
  'shell.footer': ['siteName', 'links', 'copyright']
};

/** Each loaded theme's kits' copy: a theme loaded again (a newer release, or a rebuilt one) is read afresh. */
const lookups = new WeakMap<object, Map<string, CopyLookup>>();

/** A copyright line that says nothing but the holder and the year, all rights reserved or not: the site's own. */
const PLAIN_COPYRIGHT = /^©\s*(?:\d{4}\s*[-–—]\s*)?\{year\}\s+\{siteName\}\.?(?:\s+All rights reserved\.?)?$/i;

/** The copyright line a site starts with when its kit adds nothing to it: the holder and the year. */
const plainCopyright = (holder: string) => fillSiteName('© {year} {siteName}.', holder);

/**
 * The holder a copyright line names when it is one of the kit's lines with sample words (#6243), with one of `names`
 * as the holder; null for any other line, the kit's plain one or one the author wrote.
 */
function sampleCopyrightHolder(copy: CopyLookup | null, line: unknown, names: readonly string[]): string | null {
  if (!copy || typeof line !== 'string') return null;
  for (const t of copy.copyright) for (const n of names) if (n.trim() && fillSiteName(t, n) === line) return n;
  return null;
}

/** The kit a site was made from and the names its copy may give the site: the one it was written with, and the site's own. */
function siteCopy(state: ProjectState): { copy: CopyLookup | null; made: string | null } {
  const made =
    typeof state.manifest.starterSiteName === 'string' && state.manifest.starterSiteName.trim() ? state.manifest.starterSiteName : null;
  const kit = state.manifest.starterKit;
  return { copy: made && kit && typeof kit.theme === 'string' && typeof kit.kit === 'string' ? starterCopy(kit) : null, made };
}

/** The names a copyright line may give as its holder: the one the kit wrote with, and the site's name now (a rename follows it). */
const holderNames = (made: string | null, siteName: unknown): string[] =>
  [...new Set([made, typeof siteName === 'string' ? siteName : null])].filter((n): n is string => !!n?.trim());

/**
 * The plain copyright line to put in place of `line`, when `line` is still the kit's with its sample words after the
 * holder (#6243): "© {year} Harbor Studio." for "© {year} Harbor Studio. Interior design … in Millbrook." Null for any
 * other line, which is the site's own.
 */
export function plainStarterCopyright(state: ProjectState, line: unknown): string | null {
  const { copy, made } = siteCopy(state);
  const holder = sampleCopyrightHolder(copy, line, holderNames(made, state.site.name));
  return holder === null ? null : plainCopyright(holder);
}

/**
 * Whether the shared footer's tagline `value` is the kit's own sample line (#6243), apart from the site's description
 * the kit gave it, which follows the description and goes with it instead.
 */
export function isStarterTagline(state: ProjectState, value: unknown): boolean {
  const { copy, made } = siteCopy(state);
  if (!copy || !made || typeof value !== 'string' || !value.trim()) return false;
  // Said with other spacing or line breaks, a tagline still follows the description (taglinePlacements' rule).
  const description = shortWords(fillSiteName(copy.siteDescription.split(NAME).join('{siteName}'), made));
  return isStarterCopy(copy.fields.get(`shell.footer|${TAGLINE_PROP}|`), value, [made]) && shortWords(value) !== description;
}

/** A site kit's copy, read once per kit (null while its theme is not installed or cannot make it). */
function starterCopy(kit: { theme: string; kit: string }): CopyLookup | null {
  const theme = findTheme(kit.theme);
  if (!theme) return null;
  const kits = lookups.get(theme) ?? new Map<string, CopyLookup>();
  lookups.set(theme, kits);
  const key = kit.kit;
  const known = kits.get(key);
  if (known) return known;
  try {
    const made = kitStarterCopy(kit.theme, kit.kit, NAME);
    const fields = new Map<string, string[]>();
    const byProp = new Map<string, string[]>();
    const copyright: string[] = [];
    const add = (componentId: string, key: string, v: unknown) => {
      if (!wordsOf(v).trim() || wordsOf(v).trim() === NAME) return;
      for (const [map, k] of [
        [fields, `${componentId}|${key}`],
        [byProp, key]
      ] as const)
        map.set(k, [...(map.get(k) ?? []), stableJson(v)]);
    };
    for (const { componentId, props } of made.placed)
      for (const [prop, v] of Object.entries(props)) {
        if (OWN_VALUES[componentId]?.includes(prop)) {
          if (componentId === 'shell.footer' && prop === COPYRIGHT_PROP && typeof v === 'string') {
            const line = v.split(NAME).join('{siteName}');
            if (!PLAIN_COPYRIGHT.test(line.trim())) copyright.push(line);
          }
          continue;
        }
        // A list's items, field by field, and a value's own words.
        if (Array.isArray(v) && v.every((it) => it && typeof it === 'object' && typeof (it as { id?: unknown }).id === 'string'))
          for (const it of v as Array<Record<string, unknown>>)
            for (const [field, x] of Object.entries(it)) field !== 'id' && add(componentId, `${prop}|${field}`, x);
        else add(componentId, `${prop}|`, v);
      }
    const elements = { text: new Set<string>(), link: new Set<string>() };
    for (const n of made.elements) {
      const words = elementWords(n)?.split(NAME).join('{siteName}');
      // A divider's mark, or the site's name alone, is nothing to write over.
      if (words && /[\p{L}\p{N}]/u.test(words.split('{siteName}').join(''))) elements[n.kind].add(words);
    }
    const lookup = {
      fields,
      byProp,
      elements,
      descriptions: made.descriptions.map(stableJson),
      copyright,
      siteDescription: made.siteDescription
    };
    kits.set(key, lookup);
    return lookup;
  } catch {
    // Its theme not loaded yet, say: read again next time.
    return null;
  }
}

/** The words a text or button element holds itself, on one line whatever its formatting; undefined for any it is bound to. */
function elementWords(n: GraphNode | undefined): string | undefined {
  const v: unknown = n?.kind === 'text' ? n.text : n?.kind === 'link' ? n.label : undefined;
  if (v === undefined || isBinding(v)) return undefined;
  return shortWords(n?.kind === 'text' && n.rich && typeof v === 'string' ? richTextToPlain(toRichText(v)) : wordsOf(v));
}

/** The text and button elements of a tree that say what the kit wrote in one (#6939), with the site's name as one of `names`. */
function kitElements(tree: NodeTree, copy: CopyLookup | null, names: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  if (!copy) return out;
  // Formatting can part the name from the full stop after it, which then keeps its own.
  const filled = (written: ReadonlySet<string>) =>
    new Set(
      [...written].flatMap((t) =>
        t.includes('{siteName}') ? names.flatMap((n) => [fillSiteName(t, n), t.split('{siteName}').join(n)].map(shortWords)) : [t]
      )
    );
  const said = { text: filled(copy.elements.text), link: filled(copy.elements.link) };
  for (const [id, n] of Object.entries(tree.nodes)) {
    const words = elementWords(n);
    if (words && (n.kind === 'text' || n.kind === 'link') && said[n.kind].has(words)) out.set(id, words);
  }
  return out;
}

/**
 * Which of `wanted`, text and button elements of `t`, the website shows on some page, each with the entry whose page
 * shows it in a collection's entry layout. A layout is read as its published entries or archive pages fill it, since an
 * entry decides a layout's conditions and whether a button it links goes anywhere, and a list of entries by its rows.
 * Read until each has been seen, and only where those not seen yet are.
 */
function shownElements(live: ProjectState, { owner, tree }: CheckedTree, wanted: ReadonlySet<string>): Map<string, string | undefined> {
  const shown = new Map<string, string | undefined>();
  const parents = treeParents(tree);
  const read = (filled: NodeTree, place: LoopPlace) => {
    const needed = new Set<string>();
    for (const id of wanted)
      if (!shown.has(id)) for (let at: string | null | undefined = id; at && !needed.has(at); at = parents.get(at)) needed.add(at);
    // Only the lists of entries around them are worked out. The rest stays, since a feed may leave out what one above it lists.
    const nodes = Object.fromEntries(Object.entries(filled.nodes).filter(([id, n]) => n.kind !== 'repeat' || needed.has(id)));
    const { tree: ready, loops } = prepareLoops(live, { rootIds: filled.rootIds, nodes }, { state: live, ...place });
    const { entry, archive } = place;
    const prune: Visit['prune'] = (n, _scope, _reportId, def) => !def && !needed.has(n.id);
    for (const id of shownWords(live, ready, { loops, prune, ...(entry && { entry }), ...(archive && { archive }) }))
      if (wanted.has(id) && !shown.has(id)) shown.set(id, entry?.entryId);
    return loops.size;
  };
  if (owner.kind === 'template') {
    for (const { collection, entry } of siteEntries(live)) {
      if (collection.settings.id !== owner.id || isDraftEntry(entry)) continue;
      read(entryArticle(live, collection, entry, { body: true }), { entry: { collectionId: owner.id, entryId: entry.id } });
      if (shown.size === wanted.size) break;
    }
  } else if (owner.kind === 'archive') {
    const layout = archiveLayout(live, owner.id);
    for (const { collectionId, entryIds } of layout ? archivePages(live) : []) {
      if (collectionId !== owner.id) continue;
      // With no list of entries left to read, the layout shows the same on every archive page.
      if (!read(layout!, { archive: { collectionId, entryIds } }) || shown.size === wanted.size) break;
    }
  } else {
    // A password protected page lists a protected collection's entries too, as it is written (generatePage).
    const locked = owner.kind === 'page' && pageProtected(live, own(live.pages, owner.id));
    read(tree, locked ? { private: true } : {});
  }
  return shown;
}

/** Every installed theme's sample pictures, as the assets a project gets for them. */
function sampleAssets(): StarterAsset[] {
  return listThemes().flatMap((t) => (t.media ?? []).map((m) => ({ id: sampleAssetId(t.id, m.id), name: m.name, alt: m.alt })));
}

/**
 * Whether a placement's value is the starter's copy: written in that section's property, or in that property of
 * another section the placement's was changed from. A value that is the placement's own design default is that design's
 * to mark (a Contact section's "Contact" eyebrow is no Page introduction's), unless the starter wrote it into that very
 * section.
 */
function starterWrote(
  copy: CopyLookup | null,
  contract: string,
  key: string,
  v: unknown,
  designDefaults: readonly unknown[],
  names: readonly string[]
): boolean {
  if (!copy) return false;
  if (isStarterCopy(copy.fields.get(`${contract}|${key}`), v, names)) return true;
  return isStarterCopy(copy.byProp.get(key), v, names) && !designDefaults.some((d) => same(d, v));
}

/** Whether a value is one the starter wrote, with the site's name as one of `names`. */
function isStarterCopy(written: string[] | undefined, v: unknown, names: readonly string[]): boolean {
  if (!written?.length) return false;
  const json = stableJson(v);
  return written.some((t) =>
    t.includes(NAME) ? names.some((n) => t.split(NAME).join(JSON.stringify(n).slice(1, -1)) === json) : t === json
  );
}

// ---------------------------------------------------------------------------
// The findings
// ---------------------------------------------------------------------------

/** The bundled sample photo whose description `alt` is, word for word. */
export function starterPhotoFor(alt: unknown): StarterAsset | undefined {
  const text = typeof alt === 'string' ? alt.trim() : '';
  return text ? sampleAssets().find((a) => a.alt === text) : undefined;
}

/**
 * Whether `alt`, on a use of `assetId` (or of no picture), is a description that came with the picture rather than one
 * written for the use: the library's suggestion for it, or the bundled sample photo's own on that photo, or on a
 * picture the Business starter left empty (#2288). A picture chosen to replace it takes its own suggestion, or none, as
 * asset.replace does, rather than keeping words about another photo.
 */
export function suppliedDescription(state: ProjectState, assetId: string | null | undefined, alt: unknown): boolean {
  const text = typeof alt === 'string' ? alt.trim() : '';
  if (!text) return false;
  const record = assetId && Object.hasOwn(state.assets.assets, assetId) ? state.assets.assets[assetId] : undefined;
  if (record?.kind === 'image' && typeof record.altSuggestion === 'string' && record.altSuggestion.trim() === text) return true;
  const sample = starterPhotoFor(text);
  if (!sample) return false;
  if (assetId) return sample.id === assetId;
  // A Business starter made without its photos fills its pictures' descriptions all the same; anywhere else a
  // description with no picture (kept after Remove) is the author's.
  return typeof state.manifest.starterSiteName === 'string' && !!state.manifest.starterSiteName.trim();
}

/** The bundled starter photos still in the library, by ID: a file the author picked to replace one (a relink) has its name. */
function starterPhotos(state: ProjectState): Map<string, StarterAsset> {
  return new Map(
    sampleAssets().flatMap((a) =>
      Object.hasOwn(state.assets.assets, a.id) && state.assets.assets[a.id]?.kind === 'image' && !state.assets.assets[a.id].originalName
        ? [[a.id, a] as const]
        : []
    )
  );
}

/** A column's name, as the table shows it: text or a number, anything else nothing. */
const cellText = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

/** The rows and columns a table shows, in order, and the words in it. */
function tableShown(v: unknown): { shape: { head: string[]; cells: string[][] }; words: string[] } | null {
  if (!v || typeof v !== 'object') return null;
  const t = v as { columns?: unknown; rows?: unknown };
  const columns = (Array.isArray(t.columns) ? t.columns : []).filter(
    (c): c is { id: string; label?: unknown } => !!c && typeof c === 'object' && typeof (c as { id?: unknown }).id === 'string'
  );
  const rows = (Array.isArray(t.rows) ? t.rows : []).filter(
    (r): r is { cells: Record<string, unknown> } =>
      !!r && typeof r === 'object' && !!(r as { cells?: unknown }).cells && typeof (r as { cells: unknown }).cells === 'object'
  );
  const head = columns.map((c) => cellText(c.label));
  // A cell's words: emphasis or a link alone leaves the sample's words as they were.
  const cells = rows.map((r) => columns.map((c) => cellWords(own(r.cells, c.id))));
  return { shape: { head, cells }, words: [...head, ...cells.flat()] };
}

/**
 * The component contract a definition places, through every copy of it (Make unique keeps a theme section's
 * properties under a project ID of its own): what the starter's copy is looked up by.
 */
function contractOf(state: ProjectState, def: ComponentDefinition): string {
  let d: ComponentDefinition | undefined = def;
  for (let guard = 0; d && d.owner !== 'theme' && d.provenance?.forkedFrom && guard < 20; guard++)
    d = own(state.components, d.provenance.forkedFrom);
  return d?.owner === 'theme' ? d.componentId : (def.provenance?.componentId ?? def.componentId);
}

/** One list item a placement shows, with the fields of it the page shows. */
interface ShownRow {
  nodeId: string;
  prop: string;
  itemId: string;
  fields: Array<{ field: string; value: unknown; words: string }>;
  /** Other fields of it the page shows, which its section's markup does not mark (MENU_UNMARKED). */
  unmarked: Array<{ field: string; words: string }>;
}

/**
 * The words a price list's item shows that Foundation's release does not mark for typing over, each with the part that
 * holds it: its category, as the heading over its group, and its badges. SiteOrigin Studio vouches for its own release,
 * only while the section renders exactly as the app ships it.
 */
const MENU_UNMARKED: Readonly<Record<string, string>> = { category: 'category', tags: 'item' };

/** How many words make a sample item's text its own: fewer ("Full service", "Monday to Friday, 9am – 5pm") is anyone's. */
const DISTINCTIVE_WORDS = 6;

const WORDS = new Intl.Segmenter('en', { granularity: 'word' });

/**
 * Whether words are long enough that a site would not have the same by chance, in a language that puts no spaces between
 * them too. Figures are no words.
 */
const distinctive = (words: string) => {
  let n = 0;
  for (const s of WORDS.segment(words)) if (s.isWordLike && /\p{L}/u.test(s.segment) && ++n >= DISTINCTIVE_WORDS) return true;
  return false;
};

/** Whether words end as a question, which as a title any answer can follow. */
const isQuestion = (words: string) => /[?？؟]$/.test(words);

/** A list's item as its design compares it: each field it has, or that field's default, and never its ID. */
const itemShape = (schema: Extract<PropSchema, { type: 'list' }>, it: unknown): string =>
  it && typeof it === 'object'
    ? stableJson(
        Object.fromEntries(
          Object.entries(schema.fields).map(([k, f]) => [k, Object.hasOwn(it, k) ? (it as Record<string, unknown>)[k] : f.default])
        )
      )
    : '';

/**
 * What an item written over in part still shows of the sample items its list starts with (#6851): the text of one long
 * enough to be that sample's own, and with it whatever else the item has the same as that sample, such as its price. An
 * item with no such text left is the author's, whatever short values it shares (#3153), and so is one that keeps only a
 * question (an FAQ's "Do you work outside the local area?"), which any answer can follow. The telling text comes first.
 * Fields another finding has `named` tell of their sample as any do, and are not listed again.
 */
function sampleLeft(
  schema: Extract<PropSchema, { type: 'list' }>,
  row: ShownRow,
  named: ReadonlySet<string>
): Array<{ field: string; words: string }> {
  const marked = row.fields.map(({ field, words }) => ({ field, words: shortWords(words) }));
  const shown = [...marked, ...row.unmarked.map(({ field, words }) => ({ field, words: shortWords(words) }))];
  const tells = ({ field, words }: { field: string; words: string }) =>
    distinctive(words) && !(field === schema.titleField && isQuestion(words));
  const left = new Set<string>();
  const telling = new Set<string>();
  for (const it of Array.isArray(schema.default) ? schema.default : []) {
    const starts = (field: string) => {
      const v = own(it as Record<string, unknown>, field);
      return shortWords(wordsOf(v === undefined ? own(schema.fields, field)?.default : v));
    };
    const same = new Set(shown.filter((f) => f.words === starts(f.field)).map((f) => f.field));
    const told = marked.filter((f) => same.has(f.field) && tells(f));
    if (!told.length) continue;
    for (const f of told) telling.add(f.field);
    for (const f of same) left.add(f);
  }
  const rest = (fields: typeof shown) => fields.filter((f) => left.has(f.field) && !named.has(f.field));
  // One of the fields its markup marks leads, so words it does not mark are never listed by themselves.
  if (!rest(marked).length) return [];
  return [...rest(shown).filter((f) => telling.has(f.field)), ...rest(shown).filter((f) => !telling.has(f.field))];
}

const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

/**
 * The sample findings of one tree the website shows (websiteTrees), in `live`, the published state: its placements'
 * sample defaults, the Business starter's copy and photos in it, and its basic elements' first words.
 */
function treeFindings(
  live: ProjectState,
  t: CheckedTree,
  copy: CopyLookup | null,
  names: readonly string[],
  photos: Map<string, StarterAsset>,
  keep: Keeper
): Diagnostic[] {
  const { owner, tree, label } = t;
  const out: Diagnostic[] = [];
  const parents = treeParents(tree);
  const found = (
    code: string,
    message: string,
    nodeId: string,
    at: SamplePlace,
    value: unknown,
    sample: SampleNaming,
    entryId?: string
  ) => {
    // What the site hides at every size, its own styles or a container's around it, shows nothing to replace.
    if (!hiddenInTree(tree, nodeId, parents))
      out.push({
        severity: 'warning',
        code,
        message: `${label}: ${message}`,
        owner,
        nodeId,
        site: siteOf(at, value),
        ...(entryId ? { entryId } : {}),
        sample
      });
  };
  const placed = (nodeId: string) => {
    const n = own(tree.nodes, nodeId);
    const def = n?.kind === 'instance' ? own(live.components, n.definitionId) : undefined;
    return n?.kind === 'instance' && def && n.props && typeof n.props === 'object' ? { n, def, contract: contractOf(live, def) } : null;
  };
  const stored = (n: { props: Record<string, unknown> }, schema: PropSchema, prop: string): unknown =>
    Object.hasOwn(n.props, prop) ? n.props[prop] : (schema as { default?: unknown }).default;
  // A price the AI made up as a placeholder (#3961), while the place still shows the text it wrote.
  const samplePrice = (n: InstanceNode, prop: string, itemId: string | undefined, field: string | undefined, value: unknown) =>
    typeof value === 'string' &&
    samplePricesOf(n).some((m) => m.prop === prop && m.itemId === itemId && m.field === field && m.value === value);
  const priceMessage = (name: string, words: string) =>
    `${name} is a sample price, ${quoted(words)}. Write the real price, or keep it as it is.`;
  const { content, known } = renderedContentKnown(live, tree);
  const rows = new Map<string, ShownRow>();
  // The export reviews the sample contact details on the pages, and in the shared header and footer a page shows: there,
  // not again here.
  const reviewed =
    owner.kind === 'page' ||
    (owner.kind === 'shell' &&
      live.site.pageOrder.some((id) => Object.hasOwn(live.pages, id) && showsPart(live.pages[id], owner.id as 'header' | 'footer')));

  const kit = kitElements(tree, copy, names);
  const wanted = new Set(kit.keys());
  // Reading a layout can take every entry's page: what it shows is kept while only pages' own content changes.
  const layout = owner.kind === 'template' || owner.kind === 'archive';
  const shown = !kit.size
    ? new Map<string, string | undefined>()
    : layout
      ? keep.shared(`sample-elements:${owner.kind}:${owner.id}`, () => shownElements(live, t, wanted))
      : shownElements(live, t, wanted);
  const said = new Set<string>();

  for (const c of content) {
    if (c.kind !== 'text' || c.computed) continue;
    if (c.source?.kind === 'node') {
      if (kit.has(c.nodeId)) kitElement(c.nodeId);
      else stub(c);
      continue;
    }
    if (c.source?.kind !== 'prop') continue;
    const { prop, itemId, field } = c.source;
    const p = placed(c.nodeId);
    const schema = own(p?.def.properties, prop);
    const part =
      p?.contract === 'pricing.menu' && prop === 'items' && itemId !== undefined && !known.has(c) ? own(MENU_UNMARKED, field) : undefined;
    if (!known.has(c) && !(p && part && rendersAsShipped(p.def) && !codePartsHidden(p.def, p.n, [part], itemId))) continue;
    if (!p || !schema || isBinding(stored(p.n, schema, prop))) continue;
    const words = wordsOf(c.value);
    if (!words.trim() || (reviewed && holdsSampleContact(words))) continue;
    const where = `${whose(p.def.name)} ${schema.label}`;
    if (itemId !== undefined) {
      if (schema.type !== 'list' || schema.feed || !field || Object.hasOwn(p.n.listSources ?? {}, prop)) continue;
      // A page list's field left empty shows its page's value, which is the page's, not the item's.
      const list = stored(p.n, schema, prop);
      const it = Array.isArray(list) ? list.find((x) => !!x && typeof x === 'object' && (x as { id?: unknown }).id === itemId) : undefined;
      const ownValue =
        it && typeof it === 'object' && Object.hasOwn(it, field)
          ? (it as Record<string, unknown>)[field]
          : (own(schema.fields, field) as { default?: unknown } | undefined)?.default;
      if (schema.pageTeaser && teaserFields(schema.pageTeaser).some(([f]) => f === field) && !wordsOf(ownValue).trim()) continue;
      const key = JSON.stringify([c.nodeId, prop, itemId]);
      const row = rows.get(key) ?? { nodeId: c.nodeId, prop, itemId, fields: [], unmarked: [] };
      if (part) row.unmarked.push({ field, words });
      else row.fields.push({ field, value: c.value, words });
      rows.set(key, row);
      continue;
    }
    // A property's own value, or one field of an object.
    const f = field === undefined ? schema : schema.type === 'object' ? own(schema.fields, field) : undefined;
    if (!f || (f.type !== 'string' && f.type !== 'richtext')) continue;
    const at: SamplePlace = { kind: 'prop', nodeId: c.nodeId, prop, ...(field !== undefined ? { field } : {}) };
    const name = field === undefined ? where : `${where} → ${f.label}`;
    const short = naming(field === undefined ? schema.label : `${schema.label} → ${f.label}`, words);
    // An object's field starts as the object's own default gives it, or else as the field's.
    const expected =
      field === undefined
        ? f.default
        : schema.type === 'object' && Object.hasOwn(schema.default ?? {}, field)
          ? schema.default[field]
          : f.default;
    if (samplePrice(p.n, prop, undefined, field, c.value)) {
      found('SAMPLE_PRICE', priceMessage(name, words), c.nodeId, at, c.value, short);
      continue;
    }
    if (
      starterWrote(copy, p.contract, `${prop}|${field ?? ''}`, c.value, [expected], names) ||
      (p.contract === 'shell.footer' &&
        prop === COPYRIGHT_PROP &&
        field === undefined &&
        sampleCopyrightHolder(copy, stored(p.n, schema, prop), holderNames(names[0] ?? null, live.site.name)) !== null)
    ) {
      found(
        'SAMPLE_STARTER_COPY',
        `${name} still shows sample text, ${quoted(words)}. Write your own, or keep it as it is.`,
        c.nodeId,
        at,
        c.value,
        short
      );
      continue;
    }
    if (f.sampleDefault && same(c.value, expected))
      found(
        'SAMPLE_DEFAULT',
        `${name} still shows the sample text its design starts with, ${quoted(words)}. Write your own, or keep it as it is.`,
        c.nodeId,
        at,
        c.value,
        short
      );
  }

  // Then what only a page's own entries show: a row's words, or a button an entry links.
  for (const id of kit.keys()) kitElement(id, true);

  // Each list item shown: one of the items a sample list starts with (one finding for the item), or else each field
  // of it that is the starter's copy, or a new item's sample text, and then what is left of a sample item written over
  // in part (one finding for all of it).
  const seeded = new Map<string, Set<string>>();
  const seededRows = (nodeId: string, prop: string, schema: Extract<PropSchema, { type: 'list' }>, list: unknown[]): Set<string> => {
    const key = JSON.stringify([nodeId, prop]);
    const had = seeded.get(key);
    if (had) return had;
    // The items a placement's copy starts with get IDs of their own, so an item is one of them by what it holds. Each
    // default item is taken by one item alone, the same one however the list is ordered: two copies of it, where it
    // starts with one, are one sample and one copy.
    const shape = (it: unknown) => itemShape(schema, it);
    const left = new Map<string, number>();
    for (const it of Array.isArray(schema.default) ? schema.default : []) left.set(shape(it), (left.get(shape(it)) ?? 0) + 1);
    const ids = new Set<string>();
    const idOf = (it: unknown) => String((it as { id?: unknown } | null)?.id ?? '');
    for (const it of [...list].sort((a, b) => (idOf(a) < idOf(b) ? -1 : idOf(a) > idOf(b) ? 1 : 0))) {
      const s = shape(it);
      const n = left.get(s) ?? 0;
      if (!n) continue;
      left.set(s, n - 1);
      ids.add(idOf(it));
    }
    seeded.set(key, ids);
    return ids;
  };
  const starts = new Map<object, Set<string>>();
  const startShapes = (schema: Extract<PropSchema, { type: 'list' }>): Set<string> => {
    let shapes = starts.get(schema);
    if (!shapes)
      starts.set(schema, (shapes = new Set((Array.isArray(schema.default) ? schema.default : []).map((it) => itemShape(schema, it)))));
    return shapes;
  };
  for (const row of rows.values()) {
    const p = placed(row.nodeId)!;
    const schema = p.def.properties[row.prop] as Extract<PropSchema, { type: 'list' }>;
    const list = stored(p.n, schema, row.prop);
    if (!Array.isArray(list)) continue;
    const index = list.findIndex((it) => !!it && typeof it === 'object' && (it as { id?: unknown }).id === row.itemId);
    // An item showing only words its markup does not mark has no field of its own to lead to.
    if (index < 0 || !row.fields.length) continue;
    const item = `${schema.itemLabel?.trim() || 'Item'} ${index + 1} of ${whose(p.def.name)} ${schema.label}`;
    // Within its section: "Card 2", or "Logos item 2" for a list whose items have no name of their own.
    const itemShort = schema.itemLabel?.trim() ? `${schema.itemLabel.trim()} ${index + 1}` : `${schema.label} item ${index + 1}`;
    // The item's name (its title field), or else its first words, leads.
    const lead = row.fields.find((f) => f.field === schema.titleField) ?? row.fields[0];
    const at = (field: string): SamplePlace => ({ kind: 'prop', nodeId: row.nodeId, prop: row.prop, itemId: row.itemId, field });
    // A field's design defaults: what a new item holds, and what the items the list starts with hold.
    const defaults = (field: string) => [
      own(schema.fields, field)?.default,
      ...(Array.isArray(schema.default) ? schema.default.map((it) => own(it as Record<string, unknown>, field)) : [])
    ];
    const starter = new Set(
      row.fields.filter((f) => starterWrote(copy, p.contract, `${row.prop}|${f.field}`, f.value, defaults(f.field), names))
    );
    if (!starter.size && schema.sampleDefault && seededRows(row.nodeId, row.prop, schema, list).has(row.itemId)) {
      found(
        'SAMPLE_DEFAULT',
        `${item} is still one of the sample items its design starts with, ${quoted(lead.words)}. Write your own, remove it, or keep it as it is.`,
        row.nodeId,
        at(lead.field),
        list[index],
        naming(itemShort, lead.words)
      );
      // A price in it made up as a placeholder is named as well, so keeping the item does not keep the price.
      for (const f of row.fields)
        if (samplePrice(p.n, row.prop, row.itemId, f.field, f.value)) {
          const label = own(schema.fields, f.field)?.label ?? f.field;
          found(
            'SAMPLE_PRICE',
            priceMessage(`${item} → ${label}`, f.words),
            row.nodeId,
            at(f.field),
            f.value,
            naming(`${itemShort} → ${label}`, f.words)
          );
        }
      continue;
    }
    // A new item's sample figure (a plan's "$0", a stat's "100") is also a real value an author writes: it is the
    // sample's only while another sample field of the item still holds the words a new item starts with (#3153).
    // Only the fields the row shows count, and an item with no sample words to go by keeps the figure named.
    const lettered = (v: unknown) => /\p{L}/u.test(wordsOf(v));
    const sampleWords = (field: string) => {
      const fs = own(schema.fields, field);
      return !!fs?.sampleDefault && lettered(fs.default);
    };
    const stillNew =
      !Object.keys(schema.fields).some(sampleWords) ||
      row.fields.some((f) => sampleWords(f.field) && same(f.value, own(schema.fields, f.field)!.default));
    const named = new Set<string>();
    for (const f of row.fields) {
      const before = out.length;
      const fs = own(schema.fields, f.field);
      const name = `${item} → ${fs?.label ?? f.field}`;
      const short = naming(`${itemShort} → ${fs?.label ?? f.field}`, f.words);
      if (samplePrice(p.n, row.prop, row.itemId, f.field, f.value))
        found('SAMPLE_PRICE', priceMessage(name, f.words), row.nodeId, at(f.field), f.value, short);
      else if (starter.has(f))
        found(
          'SAMPLE_STARTER_COPY',
          `${name} still shows sample text, ${quoted(f.words)}. Write your own, or keep it as it is.`,
          row.nodeId,
          at(f.field),
          f.value,
          short
        );
      else if (fs?.sampleDefault && same(f.value, fs.default) && (lettered(fs.default) || stillNew))
        found(
          'SAMPLE_DEFAULT',
          `${name} still shows the sample text a new item starts with, ${quoted(f.words)}. Write your own, or keep it as it is.`,
          row.nodeId,
          at(f.field),
          f.value,
          short
        );
      if (out.length > before) named.add(f.field);
    }
    // A second copy of a whole sample item is the author's (seededRows).
    if (!schema.sampleDefault || startShapes(schema).has(itemShape(schema, list[index]))) continue;
    const [first, ...also] = sampleLeft(schema, row, named).map((f) => ({ ...f, label: own(schema.fields, f.field)?.label ?? f.field }));
    if (!first) continue;
    const said = [first, ...also].map((f) => `${f.label} ${quoted(f.words)}`);
    found(
      'SAMPLE_DEFAULT',
      `${item} still shows sample ${also.length ? 'details' : 'text'} its design starts with: ${listed(said)}. Write your own, remove it, or keep it as it is.`,
      row.nodeId,
      at(first.field),
      Object.fromEntries([first, ...also].map((f) => [f.field, f.words])),
      {
        ...naming(`${itemShort} → ${first.label}`, first.words),
        ...(also.length ? { also: also.map((f) => ({ label: f.label, words: f.words })) } : {})
      }
    );
  }

  // A table its design starts with, every cell and column as it was: each table the tree shows in full (the table
  // projection), by the placement's own property that edits it. A table a design fixes is that design's to change.
  for (const { owner: at, nodeId, prop } of tableOccurrencesIn(live, owner, tree)) {
    if (at.kind !== owner.kind || at.id !== owner.id) continue;
    const p = placed(nodeId);
    const schema = own(p?.def.properties, prop);
    if (!p || schema?.type !== 'table' || !schema.sampleDefault) continue;
    const now = tableShown(stored(p.n, schema, prop));
    const start = tableShown(schema.default);
    if (!now || !start || !now.words.some((w) => w.trim()) || !same(now.shape, start.shape)) continue;
    found(
      'SAMPLE_DEFAULT',
      `${whose(p.def.name)} ${schema.label} still holds the sample rows and columns its design starts with. Write your own, or keep it as it is.`,
      nodeId,
      { kind: 'prop', nodeId, prop },
      now.shape,
      naming(schema.label, now.shape.head.filter((h) => h.trim()).join(', ') || now.words.find((w) => w.trim()))
    );
  }

  // The starter's photos, wherever the tree holds one: a placement's picture (one of its list items', or an object's),
  // a basic image, or a background. And a picture of the author's still described in a sample photo's words, which
  // stays when the photo is replaced (#2288).
  for (const [nodeId, n] of Object.entries(tree.nodes)) {
    if (!n || typeof n !== 'object') continue;
    const walk = (v: unknown, path: Array<string | number>) => {
      if (Array.isArray(v)) {
        const ids = v.map((x) =>
          x && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string' ? (x as { id: string }).id : undefined
        );
        // Counted once, so a long list is walked in one pass.
        const count = new Map<string, number>();
        for (const id of ids) if (id) count.set(id, (count.get(id) ?? 0) + 1);
        return v.forEach((x, i) => walk(x, [...path, ids[i] && count.get(ids[i]!) === 1 ? ids[i]! : i]));
      }
      if (!v || typeof v !== 'object') return;
      const id = (v as { assetId?: unknown }).assetId;
      const asset = typeof id === 'string' ? photos.get(id) : undefined;
      if (asset) photo(nodeId, n, path, asset);
      else if (typeof id === 'string') sampleAlt(nodeId, n, path, id, v as { alt?: unknown; decorative?: unknown });
      for (const [k, x] of Object.entries(v)) walk(x, [...path, k]);
    };
    walk(n, []);
  }
  return out;

  /** Where a picture at `path` of a node is fixed, and its names; null when a collection fills it. */
  function pictureAt(
    nodeId: string,
    n: (typeof tree.nodes)[string],
    path: Array<string | number>
  ): { at: SamplePlace; where: string; what: string } | null {
    const p = n.kind === 'instance' && path[0] === 'props' ? placed(nodeId) : null;
    const prop = p ? String(path[1]) : undefined;
    const schema = own(p?.def.properties, prop);
    // A list its collection fills shows the entries' pictures, not the ones it keeps.
    if (p && prop && (Object.hasOwn(p.n.listSources ?? {}, prop) || (schema?.type === 'list' && schema.feed))) return null;
    let at: SamplePlace = { kind: 'element', nodeId };
    const named = typeof n.name === 'string' && n.name.trim() ? n.name.trim() : '';
    let where = isBackgroundPath(path) ? 'a background' : n.kind === 'image' ? 'an image' : named || 'an element';
    let what = isBackgroundPath(path) ? 'Background' : n.kind === 'image' ? 'Image' : named || 'Element';
    if (p && prop && schema) {
      if (path.length === 2)
        ((at = { kind: 'prop', nodeId, prop }), (where = `${whose(p.def.name)} ${schema.label}`), (what = schema.label));
      else if (schema.type === 'object' && path.length === 3)
        ((at = { kind: 'prop', nodeId, prop, field: String(path[2]) }),
          (where = `${whose(p.def.name)} ${schema.label}`),
          (what = schema.label));
      else if (schema.type === 'list' && path.length === 4 && typeof path[2] === 'string') {
        const list = stored(p.n, schema, prop);
        const index = Array.isArray(list) ? list.findIndex((it) => (it as { id?: unknown } | null)?.id === path[2]) : -1;
        at = { kind: 'prop', nodeId, prop, itemId: path[2], field: String(path[3]) };
        where = `${schema.itemLabel?.trim() || 'Item'} ${index + 1} of ${whose(p.def.name)} ${schema.label}`;
        const fieldLabel = own(schema.fields, String(path[3]))?.label;
        what = `${schema.itemLabel?.trim() ? `${schema.itemLabel.trim()} ${index + 1}` : `${schema.label} item ${index + 1}`}${fieldLabel ? ` → ${fieldLabel}` : ''}`;
      }
    }
    return { at, where, what };
  }

  function photo(nodeId: string, n: (typeof tree.nodes)[string], path: Array<string | number>, asset: StarterAsset) {
    const place = pictureAt(nodeId, n, path);
    if (!place) return;
    const { at, where, what } = place;
    found(
      'SAMPLE_STARTER_PHOTO',
      `${where} still shows the sample photo “${asset.name}”. Replace it with a picture of your own, or keep it as it is.`,
      nodeId,
      at,
      [asset.id, path],
      naming(what, asset.name, asset.id)
    );
  }

  /**
   * A picture in the library, other than a bundled sample photo, whose description is still one of theirs word for
   * word: the photo it replaced was described, and the words were kept for a picture they don't describe.
   */
  function sampleAlt(
    nodeId: string,
    n: (typeof tree.nodes)[string],
    path: Array<string | number>,
    assetId: string,
    v: { alt?: unknown; decorative?: unknown }
  ) {
    if (v.decorative === true || isBackgroundPath(path)) return;
    const record = own(live.assets.assets, assetId);
    const sample = record?.kind === 'image' ? starterPhotoFor(v.alt) : undefined;
    const place = sample ? pictureAt(nodeId, n, path) : null;
    if (!sample || !place) return;
    const { at, where, what } = place;
    const alt = String(v.alt);
    found(
      'SAMPLE_STARTER_ALT',
      `${where} still has the alt text of the sample photo “${sample.name}”, ${quoted(alt)}. Write alt text for your own picture, or keep it as it is.`,
      nodeId,
      at,
      [assetId, alt.trim()],
      naming(`${what} alt text`, alt)
    );
  }

  /**
   * A text or button element that still says what the kit wrote in it, named once. The export's review of sample contact
   * details reads no list of entries, so one only a row shows (`inRows`) is named here.
   */
  function kitElement(nodeId: string, inRows = false) {
    const n = own(tree.nodes, nodeId);
    const words = kit.get(nodeId);
    if (!n || !words || !shown.has(nodeId) || said.has(nodeId)) return;
    said.add(nodeId);
    if (reviewed && !inRows && holdsSampleContact(words)) return;
    const [where, what] =
      n.kind === 'link'
        ? n.appearance === 'link' || n.appearance === 'plain'
          ? ['a link', 'Link']
          : ['a button', 'Button']
        : n.kind === 'text' && n.rich
          ? ['a text block', 'Text block']
          : n.kind === 'text' && typeof n.tag === 'string' && HEADING_TAGS.has(n.tag)
            ? ['a heading', 'Heading']
            : n.kind === 'text' && n.tag === 'p'
              ? ['a paragraph', 'Paragraph']
              : ['a line of text', 'Text'];
    found(
      'SAMPLE_STARTER_COPY',
      `${where} still shows sample text, ${quoted(words)}. Write your own, or keep it as it is.`,
      nodeId,
      { kind: 'element', nodeId },
      words,
      naming(what, words),
      shown.get(nodeId)
    );
  }

  /** A basic element still showing the words it was inserted with, in the shape it was inserted as. */
  function stub(c: RenderedContent) {
    const n = own(tree.nodes, c.nodeId);
    if (!n || c.source?.kind !== 'node') return;
    let what: string | undefined;
    let words = '';
    if (n.kind === 'text' && c.source.field === 'text' && !isBinding(n.text) && !isBinding(n.tag)) {
      words = n.rich ? wordsOf(n.text) : typeof n.text === 'string' ? n.text : '';
      const parent = own(tree.nodes, parents.get(n.id));
      if (words === ELEMENT_STUBS.heading && !n.rich && HEADING_TAGS.has(n.tag)) what = 'a heading';
      else if (words === ELEMENT_STUBS.paragraph && (n.rich || n.tag === 'p')) what = n.rich ? 'a text block' : 'a paragraph';
      else if (words === ELEMENT_STUBS.caption && n.tag === 'figcaption') what = 'a caption';
      // A badge's label: a span inside the badge's own span.
      else if (words === ELEMENT_STUBS.badge && n.tag === 'span' && parent?.kind === 'element' && parent.tag === 'span') what = 'a badge';
    } else if (
      n.kind === 'link' &&
      c.source.field === 'label' &&
      n.label === ELEMENT_STUBS.button &&
      resolveLink(isBinding(n.link) ? undefined : n.link, { state: live })
    ) {
      what = 'a button';
      words = n.label;
    }
    if (what)
      found(
        'SAMPLE_ELEMENT_STUB',
        `${what} still says “${words}”, the words it was added with. Write your own, or keep it as it is.`,
        n.id,
        { kind: 'element', nodeId: n.id },
        words,
        naming(capital(what.replace(/^an? /, '')), words)
      );
  }
}

/** A field of an entry that may hold the kit's words or pictures. */
interface EntryField {
  /** The name its pieces are marked under. */
  mark: string;
  label: string;
  place: Pick<EntryFieldPlace, 'field' | 'value'>;
  pieces: EntryPiece[];
  /** Whether it holds nothing but its collection's own default. */
  preset: boolean;
  /** Whether a piece is a list row's title, which as a question any answer can follow. */
  titles: (p: EntryPiece) => boolean;
}

/** The entry's fields of words and pictures that its form shows, in the form's order: its own, then its collection's. */
function entryFields(collection: Collection, entry: EntryDoc): EntryField[] {
  const ours = (field: OwnEntryField, label: string): EntryField => ({
    mark: field,
    label,
    place: { field },
    pieces: ownPieces(entry, field),
    preset: false,
    titles: () => false
  });
  const theirs = Object.entries(collection.settings.fields ?? {}).flatMap(([name, schema]): EntryField[] => {
    if (!schema || !['string', 'richtext', 'number', 'image', 'gallery', 'list'].includes(schema.type)) return [];
    // One cleared shows its collection's default, which can be the very words the kit wrote.
    const value = shownValue(entry, name, schema);
    const pieces = shownPieces(entry, name, schema).filter((p) => {
      if (schema.type !== 'list') return true;
      const cell = own(schema.fields, p.row?.cell);
      return !!cell && ['string', 'richtext', 'number', 'image'].includes(cell.type);
    });
    return [
      {
        mark: customField(name),
        label: schema.label,
        place: { field: 'body', value: name },
        pieces,
        preset: same(value, schema.default),
        titles: (p) => schema.type === 'list' && !!p.row && p.row.cell === schema.titleField
      }
    ];
  });
  return [
    ours('title', 'Title'),
    ours('excerpt', 'Excerpt'),
    ours('featuredImage', 'Featured image'),
    ...theirs,
    ...(collectionHasBody(collection.settings) ? [ours('body', 'Text')] : []),
    // Search settings belong to an entry's own page.
    ...(hasDetailPages(collection.settings)
      ? [
          ours('seoTitle', 'Search title'),
          ours('seoDescription', 'Search description'),
          ours('socialTitle', 'Sharing title'),
          ours('socialDescription', 'Sharing description'),
          ours('socialImage', 'Sharing image')
        ]
      : [])
  ];
}

/**
 * The fields of an entry written over in part that still hold what the kit gave them (#6931): those with words long
 * enough to be the kit's own, or one of its photos, and with them each short field left as the kit wrote it, such as a
 * timescale. An entry with no such words or photos left is the author's, whatever short values it shares. The telling
 * fields come first. For an entry with no page of its own (`unseen`), only the photos its galleries and lists keep on
 * the website count.
 */
function starterLeft(live: ProjectState, collection: Collection, entry: EntryDoc, unseen: boolean): SampleEntryField[] {
  const written = starterPieces(live, entry.id);
  // A picture the kit chose, while its file is still the kit's: one the author picked to replace it has its own name.
  const photo = (id: string) => {
    const asset = own(live.assets.assets, id);
    return asset?.kind === 'image' && !asset.originalName;
  };
  const telling: SampleEntryField[] = [];
  const rest: SampleEntryField[] = [];
  for (const f of entryFields(collection, entry)) {
    const kits = (p: EntryPiece | undefined) => !!p && (p.kind !== 'picture' || photo(p.value)) && written(f.mark, p);
    // A picture's alt text goes with the kit's photo while it stays: one replaced can leave it behind.
    const shown = f.pieces.filter((p, i) => !(p.kind === 'alt' && kits(f.pieces[i - 1])));
    const left = shown.filter(kits);
    const tells = shown.find((p) => {
      if (p.kind === 'picture') return kits(p) && (!unseen || !!p.row);
      if (unseen) return false;
      const says = (words: string) => distinctive(words) && !(p.kind === 'words' && f.titles(p) && isQuestion(words));
      if (kits(p)) return says(p.value);
      // A text rewritten in part still tells by a line of it long enough to be the kit's own.
      return !!p.lines?.some((value) => says(value) && written(f.mark, { ...p, value }));
    });
    // A short field rides along only while all it says is the kit's, and its own rather than its collection's default.
    if (!tells && (unseen || !left.length || left.length < shown.length || f.preset)) continue;
    const p = tells ?? left[0];
    (tells ? telling : rest).push({
      label: p.kind === 'alt' ? `${f.label} alt text` : f.label,
      at: {
        ...f.place,
        ...(p.row ? { row: p.row } : {}),
        ...(p.text && !f.place.value ? { text: p.text } : {}),
        ...(p.picture && !f.place.value ? { picture: p.picture } : {}),
        ...(p.kind === 'alt' ? { control: 'alt' as const } : p.kind === 'picture' && !p.picture ? { control: 'replace' as const } : {})
      }
    });
  }
  return telling.length ? [...telling, ...rest] : [];
}

/**
 * The collection entries the site's kit made that the website still includes with any of what it wrote (#6443, #6931):
 * each one out of drafts with a page of its own, or with files its own fields keep on the website though nothing shows
 * it. One finding for each, whatever it holds, since a layout's own findings say nothing of the entries it shows: one
 * nobody has changed as a whole, and one written over in part by the fields that are left.
 */
function entryFindings(live: ProjectState): Diagnostic[] {
  if (!live.manifest.starterEntries) return [];
  const paged = new Set(siteEntries(live).map((e) => e.entry.id));
  const out: Diagnostic[] = [];
  for (const collection of Object.values(live.collections ?? {})) {
    if (!collection?.settings || !collection.entries || typeof collection.entries !== 'object') continue;
    for (const entry of orderedEntries(collection)) {
      if (!isStarterEntry(live, entry.id)) continue;
      try {
        const found = entryFinding(live, collection, entry, !paged.has(entry.id));
        if (found) out.push(found);
      } catch {
        // One damaged by hand hides none of the others.
      }
    }
  }
  return out;
}

/** The finding for one of the kit's entries, `unseen` when it has no page of its own; null when it is the author's now. */
function entryFinding(live: ProjectState, collection: Collection, entry: EntryDoc, unseen: boolean): Diagnostic | null {
  if (unseen && !entryKeptFiles(live, collection, entry).size) return null;
  const untouched = isUntouchedStarterEntry(live, entry);
  const fields = untouched ? [] : starterLeft(live, collection, entry, unseen);
  if (!untouched && !fields.length) return null;
  const noun = entryNoun(collection);
  return {
    severity: 'warning',
    code: 'SAMPLE_STARTER_ENTRY',
    message: `${collection.settings.name}: ${quoted(entry.title)} ${
      untouched
        ? `is still a sample ${inSentence(noun)} from the starter`
        : `still has the starter’s sample content in ${listed(fields.map((f) => f.label))}`
    }${unseen ? ', and the website includes its files though it has no page of its own' : ''}. ${
      untouched ? 'Write your own, delete it or move it to drafts' : 'Replace that with your own'
    }, or keep it as it is.`,
    owner: { kind: 'entry', id: entry.id },
    // Known by its ID alone: one kept stays kept as it is written over, or when a picture replaced everywhere rewrites it.
    site: siteOf({ kind: 'entry', collectionId: collection.settings.id, entryId: entry.id }, entry.id),
    sample: { ...naming(noun, entry.title), ...(fields.length ? { fields } : {}) }
  };
}

/**
 * The sample content the website shows (see the top of this file), in the order of `trees` (websiteTrees of `live`,
 * the published state of `state`), then the site's and its pages' descriptions and sharing images, then the starter's
 * entries. Each tree's findings are kept by `keep` while the tree and what it reads are the same. A tree damaged by hand
 * into a shape the checks cannot read is skipped: this is advice, and never a reason Project health cannot open.
 */
export function sampleContentDiagnostics(
  state: ProjectState,
  live: ProjectState,
  trees: ReadonlyArray<{ owner: OwnerRef; tree: NodeTree; label: string }>,
  keep: Keeper
): Diagnostic[] {
  // Only a site made from a kit holds that kit's copy; in any other, the same words are the author's own. Its copy
  // may name the site as the starter wrote it or by the site's name now: a rebrand that only swaps the name leaves the
  // sample sentence, and the export records the current name as the starter's once the old one is gone (#6375).
  const { copy, made } = siteCopy(state);
  const names = made ? holderNames(made, live.site.name) : [];
  const photos = starterPhotos(live);
  const out: Diagnostic[] = [];
  for (const t of trees) {
    let found: Diagnostic[] = [];
    try {
      found = keep.tree(t, 'sample-content', () => treeFindings(live, t, copy, names, photos, keep));
    } catch {
      /* the structural checks say what is wrong with it */
    }
    for (const d of found) out.push(d);
  }
  const description = live.site.description;
  if (copy && isStarterCopy(copy.descriptions, description, names))
    out.push({
      severity: 'warning',
      code: 'SAMPLE_STARTER_COPY',
      message: 'The site description is still sample text. Write your own in Site details, or keep it as it is.',
      site: siteOf({ kind: 'site', field: 'description' }, description),
      sample: naming('Site description', String(description ?? ''))
    });
  const social = typeof live.site.socialImage === 'string' ? photos.get(live.site.socialImage) : undefined;
  if (social)
    out.push({
      severity: 'warning',
      code: 'SAMPLE_STARTER_PHOTO',
      message: `The site’s sharing image is still the sample photo “${social.name}”. Choose a picture of your own in Site details, or keep it as it is.`,
      site: siteOf({ kind: 'site', field: 'socialImage' }, social.id),
      sample: naming('Sharing image', social.name, social.id)
    });
  for (const id of live.site.pageOrder) {
    const page = own(live.pages, id);
    if (!page?.seo || typeof page.seo !== 'object') continue;
    const owner = { kind: 'page', id };
    const text = page.seo.description;
    if (copy && typeof text === 'string' && isStarterCopy(copy.descriptions, text, names))
      out.push({
        severity: 'warning',
        code: 'SAMPLE_STARTER_COPY',
        message: `${page.title}: its search description is still sample text. Write your own in its Search & sharing settings, or keep it as it is.`,
        owner,
        site: siteOf({ kind: 'pageSeo', pageId: id, field: 'description' }, text),
        sample: naming('Search description', text)
      });
    const shared = typeof page.seo.socialImage === 'string' ? photos.get(page.seo.socialImage) : undefined;
    if (shared)
      out.push({
        severity: 'warning',
        code: 'SAMPLE_STARTER_PHOTO',
        message: `${page.title}: its sharing image is still the sample photo “${shared.name}”. Choose a picture of your own in its Search & sharing settings, or keep it as it is.`,
        owner,
        site: siteOf({ kind: 'pageSeo', pageId: id, field: 'socialImage' }, shared.id),
        sample: naming('Sharing image', shared.name, shared.id)
      });
  }
  try {
    for (const d of keep.shared('starter-entries', () => entryFindings(live))) out.push(d);
  } catch {
    /* a collection damaged by hand: the structural checks say what is wrong with it */
  }
  return out;
}
