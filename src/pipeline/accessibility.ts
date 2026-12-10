/**
 * Project health's accessibility advice: the theme's colour pairs in each palette visitors can see, and what the
 * site's pages render that a screen reader cannot use (an HTML id given to two elements of one page, a heading with
 * no words, a link or button with no name, a video with no title or none its player can play). Warnings only: they
 * never stop a save or an export.
 */
import { getTheme } from '@catalogue/index';
import { evaluatePairs, formatRatio, isFailing } from '@shared/contrast';
import { ELEMENT_PAIR_PREFIX, elementContrastPairs } from '@shared/element-defaults';
import { hasDarkPalette, type PaletteScheme } from '@shared/color-scheme';
import { isDraftEntry, siteEntries } from '@shared/collections';
import { publishedState } from '@engine/published-state';
import { effectiveTokens } from '@engine/effective-tokens';
import { cardKey } from '@engine/card-links';
import { archivePages } from '@shared/archives';
import type { NodeTree, OwnerRef, PageDoc, ProjectState } from '@shared/types';
import {
  accessibilityProblems,
  layoutHeadings,
  pageTrees,
  partHeadings,
  treeIdUses,
  type IdUse,
  type OutlineHeading,
  type UnnamedControl,
  type VideoProblem
} from '@generator/checks';
import { loopEntries } from '@generator/collection-loops';
import { SHELL_PARTS, pagesShowing } from '@shared/page-shell';
import { loopMembers } from '@engine/collection-sources';
import { displayName } from '@engine/tree';
import type { Keeper } from '@engine/validation-cache';
import { diagnosticKey, websiteTrees, type Diagnostic } from './validate';

/** The code of a theme colour pair too faint to read in one of the site's palettes. */
export const CONTRAST_CODE = 'COLOR_CONTRAST_LOW';

/** Where a colour pair's finding is: its palette and the theme's pair, as `contrastPlace` writes it. */
export const contrastPlace = (scheme: PaletteScheme, pairId: string) => `contrast:${scheme}:${pairId}`;

/** The palette and pair a contrast finding names (see contrastPlace); null for any other place. */
export function contrastPlaceOf(site: string | undefined): { scheme: PaletteScheme; pairId: string } | null {
  const m = site ? /^contrast:(light|dark):(.+)$/.exec(site) : null;
  return m ? { scheme: m[1] as PaletteScheme, pairId: m[2] } : null;
}

/**
 * The colour pairs the theme sets against each other (its button text on the button, text on a dark section) that do
 * not reach WCAG 2.2 AA in the site's palette, and in its dark palette while visitors can see one. A pair whose colours
 * cannot be known here (a colour mixed at run time) is not reported.
 */
export function paletteContrastDiagnostics(state: ProjectState): Diagnostic[] {
  // The theme's pairs, and those the site's element defaults make (#5386).
  const themePairs = getTheme(state.site.themeId).contrastPairs ?? [];
  const pairs = [...themePairs, ...elementContrastPairs(state.tokens, effectiveTokens(state), themePairs)];
  if (!pairs.length) return [];
  const dual = hasDarkPalette(state.tokens);
  const schemes: PaletteScheme[] = dual ? ['light', 'dark'] : ['light'];
  return schemes.flatMap((scheme) =>
    evaluatePairs(effectiveTokens(state, scheme), pairs)
      .filter(isFailing)
      .map((r): Diagnostic => {
        const where = dual ? (scheme === 'dark' ? 'Dark palette' : 'Light palette') : 'Site colors';
        return {
          severity: 'warning',
          code: CONTRAST_CODE,
          message: `${where}: ${r.pair.use} has a contrast of ${formatRatio(r.ratio)}:1, below the ${r.min}:1 that keeps it readable (WCAG 2.2 AA). ${r.pair.id.startsWith(ELEMENT_PAIR_PREFIX) ? 'Choose a more readable color for it in Site styles, under Elements' : `Choose readable colors in Site styles, under Colors${dual ? `, with the ${scheme} palette shown` : ''}`}.`,
          site: contrastPlace(scheme, r.pair.id)
        };
      })
  );
}

/** The code of an HTML id given to more than one element of a page. */
export const DUPLICATE_ID_CODE = 'HTML_ID_DUPLICATE';
/** The code of a heading the page renders with no words. */
export const EMPTY_HEADING_CODE = 'EMPTY_HEADING';

const listed = (names: string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] ?? '');
const partLabel = (part: string) => (part === 'header' ? 'Header' : 'Footer');
const PLACE_NAMES: Record<string, string> = { header: 'the shared header', footer: 'the shared footer' };

/** What a tree's element is called in a finding: its placement's name, or the element's own. */
const nodeName = (state: ProjectState, tree: NodeTree, nodeId: string) =>
  Object.hasOwn(tree.nodes, nodeId) ? displayName(state, tree.nodes[nodeId]) : 'element';

/**
 * Every HTML id a page renders, once per element rendering it (treeIdUses), with what its own collection loops repeat:
 * an element with an id inside a loop renders it once per entry the loop shows.
 */
function pageIdUses(state: ProjectState, page: PageDoc): IdUse[] {
  return layoutIdUses(state, { kind: 'page', id: page.id }, pageTrees(state, page));
}

/** The ids of a layout's trees, in order, and its landmark: a page's, or a collection layout's with the shared parts around it. */
function layoutIdUses(state: ProjectState, main: OwnerRef, trees: Array<{ owner: OwnerRef; tree: NodeTree }>): IdUse[] {
  // The layout's own landmark, which its skip link goes to.
  const out: IdUse[] = [{ id: 'main', owner: main, nodeId: '' }];
  for (const { owner, tree } of trees) {
    out.push(...treeIdUses(state, owner, tree));
    const loops = loopMembers(tree);
    if (!loops.size) continue;
    const parents = new Map<string, string>();
    for (const n of Object.values(tree.nodes))
      for (const c of n.kind === 'element' || n.kind === 'repeat' ? n.children : []) parents.set(c, n.id);
    // A condition on the way from the loop decides row by row whether the element renders: such an id is not counted.
    // `seen` ends the climb in a damaged document whose element holds itself, which validation reports.
    const conditional = (id: string, loop: string) => {
      const seen = new Set<string>();
      for (let at: string | undefined = id; at && at !== loop && !seen.has(at); at = parents.get(at)) {
        seen.add(at);
        if (tree.nodes[at]?.when || tree.nodes[at]?.unless) return true;
      }
      return false;
    };
    for (const [nodeId, loop] of loops) {
      const anchor = tree.nodes[nodeId]?.anchor;
      if (!anchor || conditional(nodeId, loop.id)) continue;
      const rows = loopEntries(state, loop, {}).entries.length;
      for (let i = 0; i < rows; i++) out.push({ id: anchor, owner, nodeId });
    }
  }
  return out;
}

/**
 * The HTML ids a page renders more than once, across its own content, the shared header and footer it shows, panels
 * kept in it hidden, and what code writes out literally: a link to `#id` and anything that refers to an id reach only
 * the first. Each is reported at a later element with the id in the page's own content, when one is there, else in
 * the shared part, which is then the same finding on every page showing it.
 */
export function duplicateIdDiagnostics(state: ProjectState, page: PageDoc): Diagnostic[] {
  return duplicateIds(pageIdUses(state, page), { kind: 'page', id: page.id }, page.title);
}

/** The ids a collection layout renders more than once, with the shared header and footer around it. */
function layoutDuplicateIdDiagnostics(state: ProjectState, owner: OwnerRef, tree: NodeTree, label: string): Diagnostic[] {
  const shell = SHELL_PARTS.map((part) => ({ owner: { kind: 'shell', id: part } as OwnerRef, tree: state.site.shell[part] }));
  return duplicateIds(layoutIdUses(state, owner, [shell[0], { owner, tree }, shell[1]]), owner, label);
}

function duplicateIds(uses: IdUse[], own: OwnerRef, label: string): Diagnostic[] {
  const byId = new Map<string, IdUse[]>();
  for (const use of uses) byId.set(use.id, [...(byId.get(use.id) ?? []), use]);
  const out: Diagnostic[] = [];
  const isOwn = (o: OwnerRef) => o.kind === own.kind && o.id === own.id;
  for (const [id, uses] of byId) {
    if (uses.length < 2) continue;
    // The layout's landmark is never the one to change.
    const authored = uses.filter((u) => u.nodeId);
    const mine = authored.filter((u) => isOwn(u.owner));
    const at = mine[1] ?? mine[0] ?? authored[1] ?? authored[0];
    // The page's own content first, then the shared parts it shows.
    const places = [
      ...new Set(
        uses.map((u) =>
          !u.nodeId ? 'in the page’s layout (its main content)' : u.owner.kind === 'shell' ? `in ${PLACE_NAMES[u.owner.id]}` : 'on the page'
        )
      )
    ].sort((a, b) => Number(a !== 'on the page') - Number(b !== 'on the page'));
    const where = isOwn(at.owner) ? label : partLabel(at.owner.id);
    out.push({
      severity: 'warning',
      code: DUPLICATE_ID_CODE,
      message: `${where}: ${uses.length} elements ${listed(places)} have the ID “${id}”, so a link to #${id}, and anything else that refers to the ID, reaches only the first. Give each its own ID.`,
      owner: at.owner,
      nodeId: at.nodeId,
      site: `id:${id}`
    });
  }
  return out;
}

/**
 * The headings of an outline (headingOutline, partHeadings) that render with no words: a screen reader's list of
 * headings shows an empty one, and a visitor finds nothing under it. `label` names the page or shared part.
 */
export function emptyHeadingDiagnostics(
  state: ProjectState,
  outline: readonly OutlineHeading[],
  label: string,
  tree: NodeTree
): Diagnostic[] {
  const seen = new Map<string, number>();
  return outline.flatMap((h): Diagnostic[] => {
    if (h.text) return [];
    const place = [h.nodeId, h.defNodeId ?? null, ...(h.itemPath ?? [])];
    const key = JSON.stringify(place);
    // Two empty subheadings in one text are told apart by their order in it.
    const nth = seen.get(key) ?? 0;
    seen.set(key, nth + 1);
    const name = nodeName(state, tree, h.nodeId);
    const inside = Object.hasOwn(tree.nodes, h.nodeId) && tree.nodes[h.nodeId].kind !== 'text' ? ` in the ${name}` : '';
    return [
      {
        severity: 'warning',
        code: EMPTY_HEADING_CODE,
        message: `${label}: a Heading ${h.level}${inside} has no words, so screen readers announce an empty heading. Give it its words, or remove it.`,
        owner: h.owner,
        nodeId: h.nodeId,
        site: JSON.stringify(['heading', ...place, nth])
      }
    ];
  });
}

/** The codes of a control with no accessible name and of a video visitors cannot use, by what they are. */
const CONTROL_CODES: Record<UnnamedControl['what'], string> = {
  link: 'LINK_NAME_MISSING',
  card: 'LINK_NAME_MISSING',
  button: 'BUTTON_NAME_MISSING'
};
const VIDEO_CODES: Record<VideoProblem['kind'], Partial<Record<VideoProblem['problem'], string>>> = {
  video: { title: 'VIDEO_TITLE_MISSING', url: 'VIDEO_URL_UNSUPPORTED' },
  embed: { title: 'EMBED_TITLE_MISSING', url: 'EMBED_URL_UNSUPPORTED' },
  map: { place: 'MAP_PLACE_UNSUPPORTED' }
};
/** How a finding starts, after the item's name, by what it is and what is wrong. */
const VIDEO_LEADS: Record<VideoProblem['kind'], string> = {
  video: 'has no video its player can play.',
  embed: 'has no content it can show.',
  map: 'names no place it can show.'
};

/** What a tree renders that screen readers cannot use (accessibilityProblems), as Project health reports it. `label` names the page or shared part. */
export function treeAccessibilityDiagnostics(
  state: ProjectState,
  owner: OwnerRef,
  tree: NodeTree,
  label: string,
  broken?: ReadonlySet<string>
): Diagnostic[] {
  const { controls, videos } = accessibilityProblems(state, owner, tree, broken);
  const out: Diagnostic[] = [];
  for (const c of controls) {
    const node = Object.hasOwn(tree.nodes, c.nodeId) ? tree.nodes[c.nodeId] : undefined;
    const self = node?.kind === (c.what === 'card' ? 'element' : 'link');
    const name = nodeName(state, tree, c.nodeId);
    const subject = self ? `the ${name}` : `a ${c.what === 'card' ? 'card' : c.what} in the ${name}`;
    const message =
      c.what === 'card'
        ? `${label}: ${subject} links the whole card, but nothing in it names where it goes: no words, no picture with alt text and no accessible name. Add words or a picture with alt text to the card, or give it an accessible name.`
        : c.what === 'button'
          ? `${label}: ${subject} is a button with no words and no accessible name, so screen readers cannot say what it does. Give it a label, or an accessible name.`
          : `${label}: ${subject} is a link with no words and no accessible name, so screen readers cannot say where it goes. Give it a label, or an accessible name that says where it goes.`;
    out.push({ severity: 'warning', code: CONTROL_CODES[c.what], message, owner, nodeId: c.nodeId, site: `control:${c.key}` });
  }
  for (const v of videos) {
    const lead = v.problem === 'title' ? `the ${v.name} has no title.` : `the ${v.name} ${VIDEO_LEADS[v.kind]}`;
    const code = VIDEO_CODES[v.kind][v.problem] ?? 'VIDEO_URL_UNSUPPORTED';
    out.push({ severity: 'warning', code, message: `${label}: ${lead} ${v.message}`, owner, nodeId: v.nodeId, site: `${v.kind}:${v.key}` });
  }
  return out;
}

/**
 * Project health's accessibility advice on what the site's pages render, in site order, then the shared header and
 * footer each once while a page or a collection's page shows it: unnamed links, buttons and cards, unusable videos, and the HTML ids a page
 * renders twice. A shared part's id clash is said once, however many pages show it. The pages' empty headings are
 * reported with their heading outlines (headingDiagnostics), the shared parts' here.
 */
export function pageAccessibilityDiagnostics(state: ProjectState, keep: Keeper): Diagnostic[] {
  const out: Diagnostic[] = [];
  const said = new Set<string>();
  // The cards that render as their plain containers, worked out once, and only for a part not kept from before.
  let brokenCards: Set<string> | undefined;
  const broken = () => (brokenCards ??= new Set(keep.cards.flatMap((p) => p.cards.map(cardKey))));
  for (const id of state.site.pageOrder) {
    const page = Object.hasOwn(state.pages, id) ? state.pages[id] : undefined;
    if (!page) continue;
    const owner: OwnerRef = { kind: 'page', id };
    const found = keep.tree({ owner, tree: page, label: page.title }, 'accessibility', () => [
      ...treeAccessibilityDiagnostics(state, owner, page, page.title, broken()),
      ...duplicateIdDiagnostics(state, page)
    ]);
    for (const d of found) {
      const key = diagnosticKey(d);
      if (d.owner?.kind === 'shell' && said.has(key)) continue;
      said.add(key);
      out.push(d);
    }
  }
  // A collection's entry, index and archive pages show both shared parts, whatever the pages choose.
  const collectionPages = siteEntries(state).some((e) => !isDraftEntry(e.entry)) || archivePages(state).length > 0;
  for (const part of SHELL_PARTS) {
    if (!collectionPages && !pagesShowing(state, part).length) continue;
    const owner: OwnerRef = { kind: 'shell', id: part };
    const tree = state.site.shell[part];
    const label = partLabel(part);
    out.push(
      ...keep.tree({ owner, tree, label }, 'accessibility', () => [
        ...emptyHeadingDiagnostics(state, partHeadings(state, part), label, tree),
        ...treeAccessibilityDiagnostics(state, owner, tree, label, broken())
      ])
    );
  }
  // The collection entry and index layouts the website shows, each with the shared header and footer around it.
  for (const { owner, tree, label } of websiteTrees(publishedState(state))) {
    if (owner.kind !== 'template' && owner.kind !== 'archive') continue;
    const found = keep.tree({ owner, tree, label }, 'accessibility', () => [
      ...emptyHeadingDiagnostics(state, layoutHeadings(state, owner, tree), label, tree),
      ...treeAccessibilityDiagnostics(state, owner, tree, label, broken()),
      ...layoutDuplicateIdDiagnostics(state, owner, tree, label)
    ]);
    for (const d of found) {
      // A shared part's clash is the same finding on every page and layout showing it: said once.
      const key = diagnosticKey(d);
      if (d.owner?.kind === 'shell' && said.has(key)) continue;
      said.add(key);
      out.push(d);
    }
  }
  return out;
}
