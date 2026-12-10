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

/** A style the list offers: its changes in the light palette and, for a colour, the dark one. */
export interface StyleRow {
  id: string;
  label: string;
  changes: TokenChange[];
}

/** One kind of style the variation changed, with which palettes visitors get when that is a change too. */
export interface StyleGroup {
  domain: DesignDomain;
  label: string;
  styles: StyleRow[];
  colorScheme?: { before: string; after: string };
}

/**
 * A page the list offers, the sections changed on it that can be taken on their own, and those the branch removed,
 * which go only with the whole page.
 */
export interface PageRow {
  page: PageChange;
  sections: SectionChange[];
  removed: SectionChange[];
}

/** The changes of a review that can be picked, styles first. */
export function adoptRows(diff: DesignDiff): { styles: StyleGroup[]; pages: PageRow[] } {
  const styles: StyleGroup[] = [];
  // With a dark palette on one side only, the dark colours differ because of it: they come with the palettes.
  const single = (mode: string) => mode === 'single';
  const darkFromPalettes = !!diff.colorScheme && single(diff.colorScheme.before) !== single(diff.colorScheme.after);
  for (const domain of DESIGN_DOMAINS) {
    const rows = pickableTokens(diff, domain)
      .map((first) => ({
        id: first.id,
        label: first.label,
        changes: diff.tokens[domain].filter((t) => t.id === first.id && !(darkFromPalettes && t.scheme === 'dark'))
      }))
      .filter((row) => row.changes.length > 0);
    const scheme = domain === 'color' && diff.colorScheme ? { colorScheme: diff.colorScheme } : {};
    if (rows.length || scheme.colorScheme) styles.push({ domain, label: DOMAIN_LABELS[domain], styles: rows, ...scheme });
  }
  return {
    styles,
    pages: pickablePages(diff).map((page) => ({
      page,
      sections: pickableSections(page),
      removed: page.change === 'modified' ? page.sections.filter((s) => s.change === 'removed') : []
    }))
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

/** How much of a kind of style is ticked. */
export function groupState(group: StyleGroup, picks: Picks): 'all' | 'some' | 'none' {
  const parts = [...group.styles.map((s) => picks.tokens.has(s.id)), ...(group.colorScheme ? [picks.colorScheme] : [])];
  const on = parts.filter(Boolean).length;
  return on === 0 ? 'none' : on === parts.length ? 'all' : 'some';
}

/** How many of a kind of style's changes are ticked, of how many it has: what its collapsed row says. */
export function groupCount(group: StyleGroup, picks: Picks): { on: number; total: number } {
  const parts = [...group.styles.map((s) => picks.tokens.has(s.id)), ...(group.colorScheme ? [picks.colorScheme] : [])];
  return { on: parts.filter(Boolean).length, total: parts.length };
}

/** A kind of style ticked whole, or cleared when it was all ticked already. */
export function toggleGroup(group: StyleGroup, picks: Picks): Picks {
  const on = groupState(group, picks) !== 'all';
  const tokens = new Set(picks.tokens);
  for (const s of group.styles) {
    if (on) tokens.add(s.id);
    else tokens.delete(s.id);
  }
  return { ...picks, tokens, ...(group.colorScheme ? { colorScheme: on } : {}) };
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

/** Only what the review still lists: a tick on something it no longer offers is let go. */
export function keptPicks(picks: Picks, rows: { styles: StyleGroup[]; pages: PageRow[] }, otherTheme = false): Picks {
  // A branch on another theme offers no styles to pick: one ticked before it changed theme can't stay ticked.
  const tokens = new Set(otherTheme ? [] : rows.styles.flatMap((g) => g.styles.map((s) => s.id)));
  const pages = new Set(rows.pages.map((r) => r.page.id));
  const sections = new Set(rows.pages.flatMap((r) => r.sections.map((s) => sectionKey(r.page.id, s.id))));
  return {
    tokens: new Set([...picks.tokens].filter((id) => tokens.has(id))),
    colorScheme: picks.colorScheme && !otherTheme && rows.styles.some((g) => !!g.colorScheme),
    pages: new Set([...picks.pages].filter((id) => pages.has(id))),
    sections: new Set([...picks.sections].filter((k) => sections.has(k)))
  };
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
