import type { LinkValue, OwnerRef, PropSchema, ProjectState } from '@shared/types';
import { labelKeyFor } from '@shared/component-props';
import { allTrees } from './tree';
import { effectiveItem } from '@shared/page-teasers';
import { listCellDefaults, listCellLabel, listFieldCells } from '@shared/list-field';

/** What holds a stored link: the header, footer, a page or a component, a collection's field defaults (as its layout), or a collection entry's text and fields. */
export type LinkHolder = OwnerRef | { kind: 'entry'; id: string; collectionId: string };

/** A stored link to a page or entry: what it is called and where it lives, for reviewing what a change to it moves. */
export interface PageLinkUse {
  /** The stored value itself: changing it changes the link. */
  link: LinkValue;
  /** The header, footer, page, component or entry that holds it. */
  owner: LinkHolder;
  /** That holder by name: Header, Footer, a page's title or a component's name. */
  where: string;
  /** The link's text, its paired label, its list item's title, or else the name of the field that holds it. */
  label: string;
  /** For a link held in a tree (a page, the header or footer, a design or a layout): the node that holds it. */
  nodeId?: string;
  /**
   * For a card in a page list (a list item that stands for this page): the list that holds it. Deleting the page
   * takes the card out of that list rather than pointing it at another page.
   */
  card?: { items: unknown[]; item: object };
}

/** Where a page or entry that holds a link is, to tell it from another of the same title. */
export function linkAddress(state: ProjectState, owner: LinkHolder): string | undefined {
  if (owner.kind === 'page') return `at ${state.pages[owner.id]?.route}`;
  if (owner.kind === 'entry' && 'collectionId' in owner)
    return `with the slug ${state.collections[owner.collectionId]?.entries[owner.id]?.slug}`;
  return undefined;
}

const text = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

/**
 * Every stored link to `pageId` from the rest of the site: shared header and footer, other pages, component trees and
 * component defaults, collection entries' text, links inside rich text included. Links on the page itself go with it,
 * so they are not listed. One row per stored value, so an edit to the rows changes exactly the links the site holds.
 */
export function pageLinkUses(state: ProjectState, pageId: string): PageLinkUse[] {
  return linkUses(state, 'page', pageId);
}

/**
 * Every stored link to `pageId` from the rest of the site, each with the node that holds it in a tree, a page list's
 * cards read as any other row: every link to the page inside a card is its own row, for a card that stays (#6928).
 * `also` takes other stored links too (a typed address of the page's).
 */
export function pageLinkUsesInPlace(state: ProjectState, pageId: string, also?: (v: LinkValue) => boolean): PageLinkUse[] {
  return storedLinks(state, (v) => (v.type === 'page' && v.target === pageId) || !!also?.(v), { skipPage: pageId, nodes: true });
}

/** Every stored link to any of `pageIds` from anywhere in the project, in one walk: pages of another site a redesign left links to (#5933). */
export function formerPageLinkUses(state: ProjectState, pageIds: ReadonlySet<string>): PageLinkUse[] {
  return linkUses(state, 'page', pageIds);
}

/**
 * Every stored link to any of the collection entries `entryIds` from anywhere else in the project, in one walk. Links
 * those entries hold themselves go with them, so they are not listed.
 */
export function entryLinkUses(state: ProjectState, entryIds: string | ReadonlySet<string>): PageLinkUse[] {
  return linkUses(state, 'entry', typeof entryIds === 'string' ? new Set([entryIds]) : entryIds);
}

/** Every stored link to the index of the collection `collectionId`, from anywhere in the project, its own entries included. */
export function collectionLinkUses(state: ProjectState, collectionId: string): PageLinkUse[] {
  return linkUses(state, 'collection', collectionId);
}

/** Whether a stored link to a collection goes to its index itself, not to the archive of one of its terms or authors. */
const toIndex = (link: LinkValue) => !link.term && !link.authorId;

/**
 * Every stored link to the index of `collectionId` itself, with the node that holds each one in a tree: links to the
 * archives of its terms and authors are left out (`archiveLinkUses`).
 */
export function indexLinkUses(state: ProjectState, collectionId: string): PageLinkUse[] {
  return storedLinks(state, (v) => v.type === 'collection' && v.target === collectionId && toIndex(v), { nodes: true });
}

/** Every stored link to the archive of one of `collectionId`'s terms or authors, which the website has only with its index. */
export function archiveLinkUses(state: ProjectState, collectionId: string): PageLinkUse[] {
  return collectionLinkUses(state, collectionId).filter((u) => !toIndex(u.link));
}

/** Points each link at the page `pageId`, at its top: its words, and whether it opens a new tab, stay as they are. */
export function pointAtPage(links: Iterable<LinkValue>, pageId: string): void {
  for (const link of links) {
    link.type = 'page';
    link.target = pageId;
  }
}

/**
 * Field settings as given to `collection.update`, with the links their defaults hold to the index of `collectionId`
 * pointed at `pageId`: the same change as the stored defaults they replace take. `fields` is left as it is.
 */
export function pointFieldDefaults(
  fields: Record<string, Record<string, unknown>>,
  collectionId: string,
  pageId: string
): Record<string, Record<string, unknown>> {
  const next = structuredClone(fields);
  const links: LinkValue[] = [];
  const walk = (v: unknown) => {
    if (!v || typeof v !== 'object') return;
    const l = v as LinkValue;
    if (l.type === 'collection' && l.target === collectionId && toIndex(l)) links.push(l);
    else Object.values(v).forEach(walk);
  };
  const linking = (f: Record<string, unknown> | undefined) => f?.type === 'link' || f?.type === 'richtext';
  for (const f of Object.values(next)) {
    if (linking(f)) walk(f.default);
    else if (f?.type === 'list' && f.fields && typeof f.fields === 'object')
      for (const cell of Object.values(f.fields as Record<string, Record<string, unknown>>)) if (linking(cell)) walk(cell.default);
  }
  pointAtPage(links, pageId);
  return next;
}

/**
 * Text's links to the archives of `collectionId`'s terms, kept to the terms it has (#2278): one to `renamed`'s old ID
 * follows it to its new one, and one to a term it no longer has goes to its index instead.
 */
export function settleTermLinks(state: ProjectState, collectionId: string, renamed?: { taxonomy: string; from: string; to: string }): void {
  const taxonomies = state.collections?.[collectionId]?.settings.taxonomies ?? {};
  for (const { link } of collectionLinkUses(state, collectionId)) {
    const term = link.term;
    if (!term) continue;
    if (renamed && term.taxonomy === renamed.taxonomy && term.id === renamed.from) link.term = { taxonomy: term.taxonomy, id: renamed.to };
    else if (!Object.hasOwn(taxonomies, term.taxonomy) || !Object.hasOwn(taxonomies[term.taxonomy].terms ?? {}, term.id)) delete link.term;
  }
}

/** Links to the archive of author `authorId` in any collection (#4339), once the author is removed: each goes to its collection's index. */
export function settleAuthorLinks(state: ProjectState, authorId: string): void {
  for (const collectionId of Object.keys(state.collections ?? {}))
    for (const { link } of collectionLinkUses(state, collectionId)) if (link.authorId === authorId) delete link.authorId;
}

function linkUses(state: ProjectState, kind: 'page' | 'entry' | 'collection', target: string | ReadonlySet<string>): PageLinkUse[] {
  const ids = typeof target === 'string' ? new Set([target]) : target;
  return storedLinks(state, (v) => v.type === kind && ids.has(v.target), {
    // Links on the page or entries themselves go with them.
    skipPage: kind === 'page' && typeof target === 'string' ? target : undefined,
    skipEntries: kind === 'entry' ? ids : undefined,
    cards: kind === 'page'
  });
}

/** An anchor ID as links store it: without its "#". */
const fragment = (v: unknown) => (typeof v === 'string' ? v.replace(/^#/, '') : '');

/**
 * Every stored link that names the anchor `anchor` (#6023): "on this page" links to it from anywhere, and links to
 * `pageId` with it as their section, the page's own included. Which of them reach the section that holds it is
 * for the caller to say, by where each one is held.
 */
export function sectionLinkUses(state: ProjectState, pageId: string | null, anchor: string): PageLinkUse[] {
  return storedLinks(
    state,
    (v) =>
      sectionLinkShape(v) &&
      ((v.type === 'anchor' && fragment(v.target) === anchor) ||
        (v.type === 'page' && (pageId === null || v.target === pageId) && fragment(v.anchor) === anchor)),
    { nodes: true }
  );
}

/** All a link to a section holds: a value with anything else in it is a component's own data that only looks like one. */
const SECTION_LINK_KEYS = new Set(['type', 'target', 'anchor', 'query', 'newTab']);
export const sectionLinkShape = (v: object) => Object.keys(v).every((k) => SECTION_LINK_KEYS.has(k));

/**
 * Every stored value `match` takes for a link, from anywhere in the project. `skipPage` and `skipEntries` leave out
 * the links those hold; `cards` names a page list's card by the page it stands for, so it can go with that page;
 * `nodes` names the node that holds each link in a tree.
 */
function storedLinks(
  state: ProjectState,
  match: (v: LinkValue) => boolean,
  opts: { skipPage?: string; skipEntries?: ReadonlySet<string>; cards?: boolean; nodes?: boolean }
): PageLinkUse[] {
  const out: PageLinkUse[] = [];
  const seen = new Set<object>();
  const pageId = opts.skipPage;
  const isTarget = (v: unknown): v is LinkValue =>
    !!v &&
    typeof v === 'object' &&
    typeof (v as LinkValue).type === 'string' &&
    typeof (v as LinkValue).target === 'string' &&
    match(v as LinkValue);
  /** The node of a tree whose links are being read, for each link to name its holder by. */
  let holder: string | undefined;
  const add = (link: LinkValue, owner: LinkHolder, where: string, label: string, card?: PageLinkUse['card']) => {
    if (seen.has(link)) return;
    seen.add(link);
    out.push({ link, owner, where, label, ...(card ? { card } : {}), ...(opts.nodes && holder !== undefined ? { nodeId: holder } : {}) });
  };
  /** Leave out every link to the page inside a value (a card that goes with the page). */
  const skip = (x: unknown) => {
    if (Array.isArray(x)) return x.forEach(skip);
    if (!x || typeof x !== 'object') return;
    if (isTarget(x)) seen.add(x);
    Object.values(x).forEach(skip);
  };
  /** Every link in a value; one inside rich text is named by its own text. */
  const collect = (v: unknown, owner: LinkHolder, where: string, label: string) => {
    const walk = (x: unknown, parent?: Record<string, unknown>) => {
      if (Array.isArray(x)) return x.forEach((y) => walk(y));
      if (!x || typeof x !== 'object') return;
      if (isTarget(x)) add(x, owner, where, (parent?.link === x && text(parent.text)) || label);
      for (const y of Object.values(x)) walk(y, x as Record<string, unknown>);
    };
    walk(v);
  };
  /** Property values named the way the generated components show them: by a paired label, or by a list item's title. */
  const props = (values: Record<string, unknown>, schemas: Record<string, PropSchema>, owner: OwnerRef, where: string) => {
    for (const [key, value] of Object.entries(values)) {
      const schema = Object.hasOwn(schemas, key) ? schemas[key] : undefined;
      const labelKey = labelKeyFor(key);
      const paired = Object.hasOwn(values, labelKey)
        ? values[labelKey]
        : Object.hasOwn(schemas, labelKey)
          ? schemas[labelKey].default
          : undefined;
      const name = text(paired) || schema?.label || key;
      // An object's link is named by the label beside it in the object, else by the object's name.
      if (schema?.type === 'object' && value && typeof value === 'object' && !Array.isArray(value)) {
        const obj = value as Record<string, unknown>;
        for (const [f, v] of Object.entries(obj)) {
          const own = labelKeyFor(f);
          collect(
            v,
            owner,
            where,
            text(Object.hasOwn(obj, own) ? obj[own] : Object.hasOwn(schema.fields, own) ? schema.fields[own].default : undefined) || name
          );
        }
        continue;
      }
      if (schema?.type !== 'list' || !Array.isArray(value)) {
        collect(value, owner, where, name);
        continue;
      }
      for (const item of value as Array<Record<string, unknown>>) {
        if (!item || typeof item !== 'object') continue;
        // A page list's card is named by the title it shows, its page's own when it has none.
        const shown = effectiveItem(state, schema, item);
        const title = text(shown[schema.titleField ?? 'label']) || schema.itemLabel || name;
        const teaser = schema.pageTeaser;
        if (teaser && opts.cards && isTarget(item[teaser.link])) {
          add(item[teaser.link] as LinkValue, owner, where, title, { items: value as unknown[], item });
          // Any other link to the page inside that card goes with the card: it needs nowhere else to point.
          skip(item);
          continue;
        }
        // A field's own label ("Book a visit" for a card's link) names it before the item's title does.
        for (const f of Object.keys(schema.fields)) {
          const fieldLabel = labelKeyFor(f);
          collect(item[f], owner, where, (Object.hasOwn(schema.fields, fieldLabel) && text(item[fieldLabel])) || title);
        }
        collect(item, owner, where, title);
      }
    }
  };
  for (const { owner, tree, label: where } of allTrees(state)) {
    if (owner.kind === 'page' && owner.id === pageId) continue;
    for (const n of Object.values(tree.nodes)) {
      holder = n.id;
      if (n.kind === 'link' && isTarget(n.link)) add(n.link, owner, where, text(n.label) || n.name || 'Button');
      if (n.kind === 'instance') {
        const def = state.components[n.definitionId];
        props(n.props, def?.properties ?? {}, owner, where);
      }
      collect(n, owner, where, n.name ?? 'Link');
    }
  }
  holder = undefined;
  for (const def of Object.values(state.components)) {
    const owner: OwnerRef = { kind: 'component', id: def.id };
    const where = `${def.name} (default)`;
    props(Object.fromEntries(Object.entries(def.properties).map(([k, s]) => [k, s.default])), def.properties, owner, where);
    collect(def.properties, owner, where, def.name);
  }
  for (const p of Object.values(state.pages)) if (p.id !== pageId) collect(p.seo, { kind: 'page', id: p.id }, p.title, 'Page settings');
  for (const c of Object.values(state.collections ?? {})) {
    // Only the text and link and rich text fields hold links, and a list field's link and rich text cells (#2935):
    // other custom fields and cells are plain values, whatever they are named, so each field's value is read by its
    // kind and never the values as a whole.
    const linking = Object.entries(c.settings.fields ?? {}).filter(
      ([, f]) => f?.type === 'link' || f?.type === 'richtext' || f?.type === 'list'
    );
    for (const [, f] of linking) {
      const where = `${c.settings.name} (default)`;
      if (f.type !== 'list') collect(f.default, { kind: 'template', id: c.settings.id }, where, f.label);
      else
        for (const [key, cell] of listCellDefaults(f, ['link', 'richtext']))
          collect(cell.default, { kind: 'template', id: c.settings.id }, where, `${f.label} › ${cell.label || key}`);
    }
    for (const e of Object.values(c.entries)) {
      if (opts.skipEntries?.has(e.id)) continue;
      const owner: LinkHolder = { kind: 'entry', id: e.id, collectionId: c.settings.id };
      const where = `${typeof e.title === 'string' ? e.title : e.id} (${c.settings.name})`;
      collect(e.body, owner, where, 'Entry text');
      for (const [name, f] of linking) {
        if (!e.values || !Object.hasOwn(e.values, name)) continue;
        if (f.type !== 'list') collect(e.values[name], owner, where, f.label);
        else
          for (const cell of listFieldCells(f, e.values[name], ['link', 'richtext']))
            collect(cell.value, owner, where, listCellLabel(f, cell));
      }
    }
  }
  return out;
}
