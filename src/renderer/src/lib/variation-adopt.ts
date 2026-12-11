/**
 * Choosing what to take from a design variation (#5177): the changes its review lists that can be picked (styles by
 * kind, then pages with the sections that changed on them), what the author has ticked, and what the editor says once
 * they are applied. Plain functions over the review, so the dialog and its tests ask the same questions.
 */
import {
  DESIGN_DOMAINS,
  type DesignDiff,
  type ComponentChange,
  type DesignDomain,
  type PageChange,
  type SectionChange,
  type TokenChange
} from '@shared/design-diff';
import {
  pickablePages,
  pickableSections,
  pickableTokens,
  type VariationCarried,
  type VariationPick,
  type VariationSide,
  type VariationSides,
  type WholeOnlyChange,
  type WholeOnlyKind
} from '@shared/variation-adopt';

/** What each kind of style is called in the list. */
export const DOMAIN_LABELS: Record<DesignDomain, string> = {
  color: 'Colors',
  typography: 'Typography',
  spacing: 'Spacing',
  shape: 'Corners and shadows'
};

/** Which palettes visitors get, as the list names them. */
export const PALETTE_LABELS: Record<string, string> = {
  single: 'One palette',
  system: 'Light and dark, by their device',
  toggle: 'Light and dark, by a header switch'
};

/**
 * A style the list offers: its changes in the light palette and, for a colour, the dark one. `side` (#5437): which
 * branch made the change, when the review could tell.
 */
export interface StyleRow {
  id: string;
  label: string;
  changes: TokenChange[];
  side?: VariationSide;
}

/** One kind of style the variation changed, with which palettes visitors get when that is a change too. */
export interface StyleGroup {
  domain: DesignDomain;
  label: string;
  styles: StyleRow[];
  colorScheme?: { before: string; after: string; side?: VariationSide };
}

/**
 * A page the list offers, the sections changed on it that can be taken on their own, and those the branch removed,
 * which go only with the whole page. `side` and `sides` (#5437): which branch changed the page, and each of its
 * sections by ID, when the review could tell.
 */
export interface PageRow {
  page: PageChange;
  sections: SectionChange[];
  removed: SectionChange[];
  side?: VariationSide;
  sides?: Record<string, VariationSide>;
}

/**
 * Whether a change is the variation's own (#5437): one a kind of style ticked whole takes. A change made on the branch
 * open in the chat, alone or as well, is ticked only on its own, so ticking a whole kind never undoes it. Every change
 * is, when the review couldn't tell.
 */
export const fromVariation = (side: VariationSide | undefined) => !side || side === 'source';

/**
 * The changes of a review that can be picked, styles first, each with which branch made it when `sides` says (#5437).
 */
export function adoptRows(diff: DesignDiff, sides?: VariationSides): { styles: StyleGroup[]; pages: PageRow[] } {
  const styles: StyleGroup[] = [];
  // With a dark palette on one side only, the dark colours differ because of it: they come with the palettes.
  const single = (mode: string) => mode === 'single';
  const darkFromPalettes = !!diff.colorScheme && single(diff.colorScheme.before) !== single(diff.colorScheme.after);
  for (const domain of DESIGN_DOMAINS) {
    const rows = pickableTokens(diff, domain)
      .map((first): StyleRow => ({
        id: first.id,
        label: first.label,
        changes: diff.tokens[domain].filter((t) => t.id === first.id && !(darkFromPalettes && t.scheme === 'dark')),
        ...(sides && Object.hasOwn(sides.tokens, first.id) ? { side: sides.tokens[first.id] } : {})
      }))
      .filter((row) => row.changes.length > 0);
    const scheme =
      domain === 'color' && diff.colorScheme
        ? { colorScheme: { ...diff.colorScheme, ...(sides?.colorScheme ? { side: sides.colorScheme } : {}) } }
        : {};
    if (rows.length || scheme.colorScheme) styles.push({ domain, label: DOMAIN_LABELS[domain], styles: rows, ...scheme });
  }
  return {
    styles,
    pages: pickablePages(diff).map((page) => {
      const of = sides && Object.hasOwn(sides.pages, page.id) ? sides.pages[page.id] : undefined;
      return {
        page,
        sections: pickableSections(page),
        removed: page.change === 'modified' ? page.sections.filter((s) => s.change === 'removed') : [],
        ...(of ? { side: of.side, sides: of.sections } : {})
      };
    })
  };
}

/** A count with its noun, one or many: `1 edit`, `3 edits`. */
const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** A property's or variant axis's name as words: `ctaLabel` is `cta label`. */
const words = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();

/** Up to two names and how many more: `heading and image`, `heading, image and 3 more`. */
function few(names: string[], total = names.length): string {
  const shown = names.slice(0, total > 2 ? 2 : total);
  return total > shown.length ? `${shown.join(', ')} and ${total - shown.length} more` : listed(shown);
}

/**
 * What changed in a section the list offers (#5407), in a few words, so sections that share a name (“Section”, “Hero”)
 * can be told apart: what of the placement it is changed (its properties by name, its variant, its styles), the
 * components changed inside it by name, and how many other edits (text, images, styles). A move isn't said: picked on
 * its own, a section's changes apply where it is here. Null for a section the review says nothing more of.
 */
export function sectionHint(sec: SectionChange): string | null {
  const parts: string[] = [];
  // A section that is one placed component is told by what changed of that placement, never by its own name again.
  const own = sec.components.find((c) => c.id === sec.id);
  if (own && own.change === 'modified') {
    const props = own.props ?? [];
    const choices = own.variantChoices ?? [];
    // Its label is the section's own, so a swap is said as one.
    if (own.replaced) parts.push('component replaced');
    // One property's words, as it now reads, tell two sections with the same change apart.
    const said = props.length === 1 && !own.moreProps ? /^"(.+)"$/.exec(props[0].after ?? '')?.[1] : undefined;
    if (said) parts.push(`${words(props[0].name)} now “${said}”`);
    else if (props.length)
      parts.push(
        `${few(
          props.map((p) => words(p.name)),
          props.length + (own.moreProps ?? 0)
        )} changed`
      );
    else if (choices.length) parts.push(`${few(choices.map((c) => words(c.name)))} changed`);
    else if (own.variants) parts.push('variant changed');
    else if (own.styles) parts.push('styles changed');
    else if (own.settings) parts.push('settings changed');
  }
  const inner = sec.components.filter((c) => c !== own);
  const named = (pick: (c: ComponentChange) => boolean) => [...new Set(inner.filter(pick).map((c) => c.label))];
  // Come from another section of the page with nothing of its own changed.
  const onlyMoved = (c: ComponentChange) => !!c.moved && !c.props?.length && !c.variants && !c.styles && !c.settings && !c.replaced;
  for (const [names, verb] of [
    [named((c) => c.change === 'added'), 'added'],
    [named((c) => c.change === 'modified' && !onlyMoved(c)), 'changed'],
    [named((c) => c.change === 'modified' && onlyMoved(c)), 'moved here'],
    [named((c) => c.change === 'removed'), 'removed']
  ] as const)
    if (names.length) parts.push(`${few(names)} ${verb}`);
  if (sec.edits) parts.push(parts.length ? counted(sec.edits, 'other edit', 'other edits') : counted(sec.edits, 'edit', 'edits'));
  if (!parts.length) return null;
  const text = parts.join(', ');
  return text[0].toUpperCase() + text.slice(1);
}

/** Names in quotes, in a sentence. */
const quotedList = (names: string[]) => listed(names.map((n) => `“${n}”`));
/** `the “A” page`, `the “A” and “B” pages`. */
const namedKind = (names: string[] | undefined, one: string, many: string, none: string) =>
  !names?.length ? none : names.length === 1 ? `the “${names[0]}” ${one}` : `the ${quotedList(names)} ${many}`;

/** What only the whole design changes, as a sentence's two lists: what it changes, and the pages it removes. */
function wholeOnlyParts(changes: readonly WholeOnlyChange[]): { changes: string[]; removes: string[] } {
  const of = (kind: WholeOnlyKind) => changes.find((c) => c.kind === kind);
  const out: string[] = [];
  const header = !!of('header');
  const footer = !!of('footer');
  if (header || footer) out.push(header && footer ? 'the shared header and footer' : header ? 'the shared header' : 'the shared footer');
  if (of('globalCss')) out.push('the custom CSS');
  if (of('theme')) out.push('the theme');
  if (of('styles')) out.push('style settings');
  const components = of('components');
  if (components) out.push(namedKind(components.names, 'component', 'components', 'components'));
  const collections = of('collections');
  if (collections) out.push(namedKind(collections.names, 'collection', 'collections', 'collections'));
  const media = of('media');
  if (media) out.push(media.names?.length ? `${quotedList(media.names)} in the media library` : 'the media library');
  const pageSettings = of('pageSettings');
  if (pageSettings) out.push(`the settings of ${namedKind(pageSettings.names, 'page', 'pages', 'some pages')}`);
  if (of('pageOrder')) out.push('the order of the pages');
  if (of('settings')) out.push('site settings');
  if (of('sources')) out.push('external data sources');
  if (of('authors')) out.push('author profiles');
  const removed = of('removedPages');
  return { changes: out, removes: removed ? [namedKind(removed.names, 'page', 'pages', 'pages')] : [] };
}

/**
 * What the list says of what only applying variation `from`'s whole design changes (#5407), with `into` the branch it
 * would apply to: beside the changes it offers (`alone` false), or in place of them when it offers none. Null when
 * picking can take all of it.
 */
export function wholeOnlyMessage(from: string, into: string, changes: readonly WholeOnlyChange[], alone: boolean): string | null {
  const parts = wholeOnlyParts(changes);
  if (!parts.changes.length && !parts.removes.length) return null;
  // Every kind, never cut short: they are what the author decides on.
  const all = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : items[0]);
  const changesText = parts.changes.length ? `changes ${all(parts.changes)}` : '';
  const removesText = parts.removes.length ? `removes ${parts.removes[0]}` : '';
  const what = changesText && removesText ? `${changesText}, and ${removesText}` : changesText || removesText;
  return alone
    ? `Nothing here can be picked on its own: “${from}” ${what}. To apply those changes to “${into}”, choose Apply whole design… in its Use menu.`
    : `“${from}” also ${what}. Those changes can’t be picked here: to apply them to “${into}” with the rest, choose Apply whole design… in its Use menu.`;
}

/** What the author has ticked: styles by ID, the palettes, pages by ID, and sections by sectionKey. */
export interface Picks {
  tokens: ReadonlySet<string>;
  colorScheme: boolean;
  pages: ReadonlySet<string>;
  sections: ReadonlySet<string>;
}

export const NO_PICKS: Picks = { tokens: new Set(), colorScheme: false, pages: new Set(), sections: new Set() };

/** A section's key among the picks. */
export const sectionKey = (pageId: string, sectionId: string) => `${pageId}\n${sectionId}`;

/**
 * The changes of a kind of style that ticking it whole takes (#5437): the variation's own. Each made on the branch open
 * in the chat is left to be ticked on its own.
 */
function groupParts(group: StyleGroup): { styles: StyleRow[]; colorScheme: boolean } {
  return {
    styles: group.styles.filter((s) => fromVariation(s.side)),
    colorScheme: !!group.colorScheme && fromVariation(group.colorScheme.side)
  };
}

/** Whether ticking a kind of style whole would take anything (#5437): none of its changes may be the variation's own. */
export const groupTickable = (group: StyleGroup) => {
  const parts = groupParts(group);
  return parts.styles.length > 0 || parts.colorScheme;
};

/**
 * How much of a kind of style is ticked: all of what ticking it whole takes, none of its changes, or some (#5437: one
 * ticked on its own counts as some).
 */
export function groupState(group: StyleGroup, picks: Picks): 'all' | 'some' | 'none' {
  const all = [...group.styles.map((s) => picks.tokens.has(s.id)), ...(group.colorScheme ? [picks.colorScheme] : [])];
  if (!all.some(Boolean)) return 'none';
  const parts = groupParts(group);
  const whole = [...parts.styles.map((s) => picks.tokens.has(s.id)), ...(parts.colorScheme ? [picks.colorScheme] : [])];
  return whole.length && whole.every(Boolean) ? 'all' : 'some';
}

/** How many of a kind of style's changes are ticked, of how many it has: what its collapsed row says. */
export function groupCount(group: StyleGroup, picks: Picks): { on: number; total: number } {
  const parts = [...group.styles.map((s) => picks.tokens.has(s.id)), ...(group.colorScheme ? [picks.colorScheme] : [])];
  return { on: parts.filter(Boolean).length, total: parts.length };
}

/**
 * A kind of style ticked whole, or cleared when it was all ticked already: only the variation's own changes (#5437),
 * so one made on the branch open in the chat, alone or as well, stays as the author ticked it.
 */
export function toggleGroup(group: StyleGroup, picks: Picks): Picks {
  const on = groupState(group, picks) !== 'all';
  const parts = groupParts(group);
  const tokens = new Set(picks.tokens);
  for (const s of parts.styles) {
    if (on) tokens.add(s.id);
    else tokens.delete(s.id);
  }
  return { ...picks, tokens, ...(parts.colorScheme ? { colorScheme: on } : {}) };
}

const toggled = (set: ReadonlySet<string>, key: string) => {
  const next = new Set(set);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
};
export const toggleStyle = (picks: Picks, id: string): Picks => ({ ...picks, tokens: toggled(picks.tokens, id) });
export const togglePage = (picks: Picks, id: string): Picks => ({ ...picks, pages: toggled(picks.pages, id) });
export const toggleSection = (picks: Picks, pageId: string, sectionId: string): Picks => ({
  ...picks,
  sections: toggled(picks.sections, sectionKey(pageId, sectionId))
});

/** What is ticked, as adopting asks for it: a section of a page ticked whole comes with its page, so isn't named. */
export function pickOf(picks: Picks): VariationPick {
  const out: VariationPick = {};
  if (picks.tokens.size) out.tokens = [...picks.tokens];
  if (picks.colorScheme) out.colorScheme = true;
  if (picks.pages.size) out.pages = [...picks.pages];
  const sections = [...picks.sections]
    .map((k) => {
      const [pageId, sectionId] = k.split('\n');
      return { pageId, sectionId };
    })
    .filter((s) => !picks.pages.has(s.pageId));
  if (sections.length) out.sections = sections;
  return out;
}

/** How many changes are ticked, a page counting once whatever of its sections are ticked too. */
export function pickedCount(picks: Picks): number {
  const p = pickOf(picks);
  return (p.tokens?.length ?? 0) + (p.colorScheme ? 1 : 0) + (p.pages?.length ?? 0) + (p.sections?.length ?? 0);
}

type Rows = { styles: StyleGroup[]; pages: PageRow[] };

/** A change as the list shows it: which branch made it, and what it changes. */
type Shown = { side: VariationSide | undefined; what: string };

/** Each change of `rows` by its key among the picks, with which branch made it and what it changes. */
function shownOf(rows: Rows) {
  const shown = (side: VariationSide | undefined, what: unknown): Shown => ({ side, what: JSON.stringify(what) });
  const tokens = new Map(rows.styles.flatMap((g) => g.styles.map((s) => [s.id, shown(s.side, s.changes)] as const)));
  const scheme = rows.styles.find((g) => !!g.colorScheme)?.colorScheme;
  const pages = new Map(rows.pages.map((r) => [r.page.id, shown(r.side, r.page)] as const));
  const sections = new Map(
    rows.pages.flatMap((r) => r.sections.map((sec) => [sectionKey(r.page.id, sec.id), shown(r.sides?.[sec.id], sec)] as const))
  );
  return { tokens, scheme: scheme && shown(scheme.side, scheme), pages, sections };
}

/**
 * Whether a tick on a change stays as the review is made again: it is still listed, and when it was made on the branch
 * open in the chat (#5437), alone or as well, it is the very change it was when ticked. One that became that branch's
 * since, or that it changed again, undoes what the author never saw when ticking it.
 */
function stillTicked(now: Shown | undefined, before: Shown | undefined, compared: boolean): boolean {
  if (!now) return false;
  if (fromVariation(now.side) || !compared) return true;
  return !!before && before.side === now.side && before.what === now.what;
}

/**
 * Only what the review still lists: a tick on something it no longer offers is let go, and so is one on a change made
 * on the branch open in the chat (#5437) that wasn't that same change in the review before (`was`), so a tick never
 * undoes an edit made after it was ticked.
 */
export function keptPicks(picks: Picks, rows: Rows, otherTheme = false, was?: Rows): Picks {
  const now = shownOf(rows);
  const before = was ? shownOf(was) : null;
  const keeps = <K>(map: ReadonlyMap<K, Shown>, beforeMap: ReadonlyMap<K, Shown> | undefined, key: K) =>
    stillTicked(map.get(key), beforeMap?.get(key), !!before);
  return {
    // A branch on another theme offers no styles to pick: one ticked before it changed theme can't stay ticked.
    tokens: new Set(otherTheme ? [] : [...picks.tokens].filter((id) => keeps(now.tokens, before?.tokens, id))),
    colorScheme: picks.colorScheme && !otherTheme && stillTicked(now.scheme, before?.scheme, !!before),
    pages: new Set([...picks.pages].filter((id) => keeps(now.pages, before?.pages, id))),
    sections: new Set([...picks.sections].filter((k) => keeps(now.sections, before?.sections, k)))
  };
}

/**
 * What the list says beside a change made on the branch open in the chat, `into` (#5437): alone, ticking it puts back
 * the design both branches started from; made in both, ticking it replaces that branch's change. Null for the
 * variation's own.
 */
export function sideHint(side: VariationSide | undefined, into: string, what: 'change' | 'page' = 'change'): string | null {
  if (side === 'destination')
    return what === 'page'
      ? `Changed only in “${into}”. Ticked, the page goes back to how both started.`
      : `Changed only in “${into}”. Ticked, it goes back to how both started.`;
  if (side === 'both')
    return what === 'page'
      ? `Changed in “${into}” too. Ticked, this version of the page replaces those changes.`
      : `Changed in “${into}” too. Ticked, this version replaces that change.`;
  return null;
}

/**
 * What the list says of a section the variation doesn't have, which goes only with its whole page (#5437): one added
 * or changed on the branch open in the chat, `into`, since the two branched is removed by ticking the page.
 */
export const removedNote = (side: VariationSide | undefined, into: string) =>
  side === 'destination'
    ? `Added in “${into}”. Ticking the whole page removes it.`
    : side === 'both'
      ? `Changed in “${into}”. Ticking the whole page removes it.`
      : 'Goes only with the whole page';

/**
 * What the list says first of how it compared variation `from` with `into` (#5437): that it compares their designs as
 * they are now when it couldn't tell which branch made each change; that every change listed was made in `into` when
 * the variation made none; or that those made there are marked. Null when there is nothing to say.
 */
export function comparisonNote(from: string, into: string, rows: Rows, sides: VariationSides | undefined): string | null {
  if (!rows.styles.length && !rows.pages.length) return null;
  if (!sides)
    return `“${from}” and “${into}” can’t be compared from a starting design both share, so this compares their designs as they are now. A change listed may be one made in “${into}”, which ticking it would undo.`;
  const all = [
    ...rows.styles.flatMap((g) => [...g.styles.map((s) => s.side), ...(g.colorScheme ? [g.colorScheme.side] : [])]),
    ...rows.pages.flatMap((r) => [r.side, ...r.sections.map((s) => r.sides?.[s.id])])
  ];
  if (all.every((side) => side === 'destination'))
    return `“${from}” hasn’t changed any of this since the two branched: each change listed was made in “${into}”, and ticking it puts back how both started.`;
  if (all.every(fromVariation)) return null;
  return `Changes made in “${into}” since the two branched are marked. Ticking a whole kind of style leaves them out, so they stay unless ticked one at a time.`;
}

/** Names in a sentence: `A`, `A and B`, `A, B and C`, past three `A, B and 2 more`. */
function listed(names: string[]): string {
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names;
  return shown.length <= 1 ? (shown[0] ?? '') : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
}

/** What came, or would come, with picked changes, as names in a sentence. */
function needed(carried?: VariationCarried): string[] {
  return [
    ...(carried?.components ?? []).map((n) => `the “${n}” component`),
    ...(carried?.media ?? []).map((n) => `“${n}” from the media library`),
    ...(carried?.styles ?? []).map((n) => `the “${n}” style`)
  ];
}

/** What the editor says once changes from variation `title` are applied, naming what came with them. */
export function appliedMessage(title: string, whole: boolean, carried?: VariationCarried): string {
  if (whole) return `Applied the design of “${title}”.`;
  const needs = needed(carried);
  return needs.length ? `Applied changes from “${title}”, with what they need: ${listed(needs)}.` : `Applied changes from “${title}”.`;
}

/** What the list says, before they are applied, of what the ticked changes bring that wasn't ticked: null for nothing. */
export function bringsMessage(carried?: VariationCarried): string | null {
  const needs = needed(carried);
  // Every name here, not a count: the author decides on them before applying.
  return needs.length
    ? `They also bring what they need: ${needs.length > 1 ? `${needs.slice(0, -1).join(', ')} and ${needs.at(-1)}` : needs[0]}.`
    : null;
}
