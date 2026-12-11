/**
 * What a live session's guests may not do to the project, checked against the project as a guest's batch would leave
 * it (#765), where the operations alone cannot show it: change where a contact form sends visitors' messages, through
 * whatever design passes its settings on. The form's own destinations
 * (FORM_DESTINATIONS) are also refused by name before a guest's batch runs (shared/live/capabilities.ts).
 */
import type { EditOperation } from '@shared/ops';
import type { GraphNode, OwnerKind, ProjectState } from '@shared/types';
import { EMPTY_ROUTING as EMPTY, formDestinationProps, propDefault as defaultOf, routingText as text } from './form-destinations';
import { allTrees } from './tree';
import { codeImports } from './code-imports';
import { sameValue } from '@shared/same';
import { entryAuthorIds, HOST_AUTHOR_CREDITS } from '@shared/authors';
import { GUEST_WIDGET, widgetChange } from './widgets';

type Instance = Extract<GraphNode, { kind: 'instance' }>;

/**
 * A placement's value of a property, as text to compare: its own or its design's default, and the collection a list
 * is connected to, whose entries then stand in for the list's items.
 */
function valueOf(state: ProjectState, n: Instance, prop: string): string {
  const own = n.props && Object.hasOwn(n.props, prop) ? n.props[prop] : undefined;
  const value = text(
    own ?? defaultOf(Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined, prop)
  );
  const source = n.listSources && Object.hasOwn(n.listSources, prop) ? n.listSources[prop] : undefined;
  return source === undefined ? value : `${value}\u0000${JSON.stringify(source)}`;
}

/**
 * Why `after` changes where a contact form on a page or in the header or footer sends its messages, or null when it
 * does not. A placement that was there before keeps every setting that decides it, and is never swapped into or out
 * of a design that has such settings. A new one (inserted, duplicated, detached, or moved from another page) may have
 * none, or only what the host already set for that same setting of that same design: in a placement before, or in
 * a design or its defaults, which guests never write. So a guest never sends a form's messages anywhere the host did
 * not choose for it.
 */
export function guestDestinationChange(
  before: ProjectState,
  after: ProjectState,
  owners: readonly OwnerKind[] = ['page', 'shell']
): string | null {
  const was = formDestinationProps(before);
  const is = formDestinationProps(after);
  const edited = (kind: OwnerKind) => owners.includes(kind);
  // What the host set, by design and setting: a value used as one design's recipient is never another's.
  const allowed = new Set<string>();
  const at = (definitionId: string, prop: string, value: string) => `${definitionId}\u0000${prop}\u0000${value}`;
  const allows = (definitionId: string, prop: string, value: string) => EMPTY.has(value) || allowed.has(at(definitionId, prop, value));
  const collect = (state: ProjectState, props: Map<string, Set<string>>, which: (kind: OwnerKind) => boolean) => {
    for (const { owner, tree } of allTrees(state)) {
      if (!which(owner.kind)) continue;
      for (const n of Object.values(tree.nodes))
        if (n.kind === 'instance')
          for (const p of props.get(n.definitionId) ?? []) allowed.add(at(n.definitionId, p, valueOf(state, n, p)));
    }
    for (const [id, set] of props) for (const p of set) allowed.add(at(id, p, text(defaultOf(state.components[id], p))));
  };
  collect(before, was, () => true);
  collect(after, is, (kind) => !edited(kind));
  const placed = new Map<string, Instance>();
  for (const { owner, tree } of allTrees(before))
    if (edited(owner.kind))
      for (const n of Object.values(tree.nodes)) if (n.kind === 'instance') placed.set(`${owner.kind}:${owner.id}:${n.id}`, n);
  for (const { owner, tree } of allTrees(after)) {
    if (!edited(owner.kind)) continue;
    for (const n of Object.values(tree.nodes)) {
      if (n.kind !== 'instance') continue;
      const prior = placed.get(`${owner.kind}:${owner.id}:${n.id}`);
      const name = after.components[n.definitionId]?.name ?? 'a contact form';
      // Swapped for another design, into or out of one that decides where a form sends: what carries over cannot be
      // matched setting for setting, so only the host makes that swap.
      if (prior && prior.definitionId !== n.definitionId && (was.has(prior.definitionId) || is.has(n.definitionId)))
        return `Only the host can change where “${name}” sends its messages.`;
      for (const p of is.get(n.definitionId) ?? []) {
        const now = valueOf(after, n, p);
        if (prior ? now === valueOf(before, prior, p) : allows(n.definitionId, p, now)) continue;
        return `Only the host can change where “${name}” sends its messages.`;
      }
    }
  }
  return null;
}

/**
 * The name of the design of the first placement an Undo brings back (on a page or in the header or footer: in `next`,
 * the project the Undo would leave, and not in `now`) that sends a contact form's messages through a design that has
 * changed since the guest took it away (`then`: `next` with its designs as they were then); null when there is none.
 * A placement sends through its own design when that takes part in where a form sends (formDestinationProps: a form,
 * or a design that passes a setting on to one, however deep), and through each such design that one places or its
 * code imports, in turn. Whatever the host changed of those, a form brought back by a guest must send as it did, which
 * only unchanged designs guarantee; so after such a change only the host brings it back. Any other design changes
 * freely.
 */
export function reroutedForm(now: ProjectState, next: ProjectState, then: ProjectState): string | null {
  const routing = new Set([...formDestinationProps(next).keys(), ...formDestinationProps(then).keys()]);
  const changed = new Set([...routing].filter((id) => !sameValue(own(next.components, id), own(then.components, id))));
  if (!changed.size) return null;
  const through = (id: string, seen: Set<string>): Set<string> => {
    if (seen.has(id) || !routing.has(id)) return seen;
    seen.add(id);
    for (const state of [next, then]) {
      const def = own(state.components, id);
      if (def?.kind === 'code') {
        for (const other of routing) if (other !== id && codeImports(state, def, other)) through(other, seen);
      } else for (const n of Object.values(def?.tree?.nodes ?? {})) if (n.kind === 'instance') through(n.definitionId, seen);
    }
    return seen;
  };
  const shown = (kind: OwnerKind) => kind === 'page' || kind === 'shell';
  const present = new Set<string>();
  for (const { owner, tree } of allTrees(now))
    if (shown(owner.kind)) for (const id of Object.keys(tree.nodes)) present.add(`${owner.kind}:${owner.id}:${id}`);
  for (const { owner, tree } of allTrees(next)) {
    if (!shown(owner.kind)) continue;
    for (const n of Object.values(tree.nodes))
      if (
        n.kind === 'instance' &&
        !present.has(`${owner.kind}:${owner.id}:${n.id}`) &&
        [...through(n.definitionId, new Set())].some((id) => changed.has(id))
      )
        return own(next.components, n.definitionId)?.name ?? 'a contact form';
  }
  return null;
}

/**
 * Why a guest's batch, leaving the project as `after`, does something only the host may, or null when it does not:
 * adds more than GUEST_BATCH_MAX_NEW_ELEMENTS elements, changes what only the host decides of a collection's entries
 * (guestEntryChange), changes where a contact form sends its messages (guestDestinationChange), or adds an embedded
 * widget's scripts the site did not run before (#5511, engine/widgets.ts).
 */
export function guestEditProblem(before: ProjectState, after: ProjectState): string | null {
  if (elements(after) - elements(before) > GUEST_BATCH_MAX_NEW_ELEMENTS)
    return `One edit may add at most ${GUEST_BATCH_MAX_NEW_ELEMENTS} elements.`;
  return guestEntryChange(before, after) ?? guestDestinationChange(before, after) ?? (widgetChange(before, after) ? GUEST_WIDGET : null);
}

/**
 * Why a guest may not take back (`undo`) or put back (`redo`) an edit of its own, made again over the project as it is
 * now (`edit`: without it and with it), or null: what guestEditProblem refuses. An Undo takes the project from `after`
 * back to `before`, so its widgets count that way round: one that brings back an embedded widget's code the site no
 * longer holds (the host removed the rest of it since, say) adds it again, and one that takes the guest's copy of the
 * host's widget away adds nothing, even once the host has removed theirs.
 */
export function guestStepProblem(direction: 'undo' | 'redo', edit: { before: ProjectState; after: ProjectState }): string | null {
  const problem = guestEditProblem(edit.before, edit.after);
  // GUEST_WIDGET is guestEditProblem's last answer, given only when nothing else is wrong.
  if (direction === 'redo' || (problem && problem !== GUEST_WIDGET)) return problem;
  return widgetChange(edit.after, edit.before) ? GUEST_WIDGET : null;
}

const own = <T>(record: Record<string, T> | undefined, key: string): T | undefined =>
  record && typeof record === 'object' && Object.hasOwn(record, key) ? record[key] : undefined;

/** What only the host decides of an entry: its address, its dates, whether it is published, where it came from. */
const HOST_ENTRY_FIELDS = ['slug', 'publishedAt', 'updatedAt', 'publishAt', 'draft', 'source', 'imported'] as const;
/** And how search engines and the site's own search treat it. */
const HOST_ENTRY_SEO = ['noindex', 'searchHidden', 'canonical', 'structuredType'] as const;

/**
 * Why a guest is refused any change to a published entry (#4323): what visitors read is the host's to change. A guest
 * suggests a change with a pinned note on it instead, which the editor offers where the entry has a page.
 */
export const HOST_PUBLISHED_ENTRY = 'Only the host can change a published entry.';

/**
 * The first of a guest's operations that writes an entry published in `state` (#4323), or -1: for the guest's own
 * editor to hold back what the host would refuse whole (guestEntryChange), naming the operation. An entry the batch
 * adds is not in `state`, so a new draft's words go with it.
 */
export function publishedEntryEdit(state: ProjectState, operations: readonly EditOperation[]): number {
  return operations.findIndex(
    (op) => op.type === 'entry.update' && own(own(state.collections, op.collectionId)?.entries, op.entryId)?.draft === false
  );
}

/**
 * Why `after` changes what only the host decides of a collection's entries (#2187), or null when it does not. Guests
 * write drafts' words, pictures and search text, and add drafts: never a collection, never an entry deleted, never an
 * entry's address, dates, publication, origin, search engines' treatment or which of the directory's authors it credits
 * in what order (#4327, names written out are words like any other), and nothing of an entry published as the
 * batch found it (#4323), which the next export or publish would put on the website unreviewed. That is the project the
 * batch is saved over, so a draft the host published while a guest's edit was on its way is the host's by then. A new
 * entry is a draft with none of those set, under an ID nothing in the project has ever named: an old address kept
 * working for an entry, or one an export delivered for it, would otherwise become the guest's new entry's.
 */
export function guestEntryChange(before: ProjectState, after: ProjectState): string | null {
  const ids = (s: ProjectState) => Object.keys(s.collections ?? {});
  if (ids(before).length !== ids(after).length || ids(after).some((id) => !own(before.collections, id)))
    return 'Only the host can add or delete a collection.';
  const named = new Set<string>();
  for (const r of Array.isArray(before.site.redirects) ? before.site.redirects : [])
    if (typeof r?.entryId === 'string') named.add(r.entryId);
  for (const id of Object.values(before.published?.entries ?? {})) if (typeof id === 'string') named.add(id);
  for (const [cid, now] of Object.entries(after.collections)) {
    const was = own(before.collections, cid)!;
    if (was === now) continue;
    for (const id of Object.keys(was.entries)) if (!own(now.entries, id)) return 'Only the host can delete an entry.';
    for (const [id, entry] of Object.entries(now.entries)) {
      const prior = own(was.entries, id);
      if (prior === entry) continue;
      if (!prior) {
        if (entry.draft !== true) return 'Only the host can publish an entry.';
        if (named.has(id)) return 'That entry’s ID is taken. Try again.';
        if (
          (['updatedAt', 'publishAt', 'source', 'imported'] as const).some((k) => entry[k] !== undefined) ||
          HOST_ENTRY_SEO.some((k) => entry.seo?.[k] !== undefined)
        )
          return 'Only the host can set that on a new entry.';
        if (entryAuthorIds(entry).length) return HOST_AUTHOR_CREDITS;
        continue;
      }
      // The directory's authors it credits, in their order, are the host's (#4327); names written out around them are not.
      if (!sameValue(entryAuthorIds(prior), entryAuthorIds(entry))) return HOST_AUTHOR_CREDITS;
      for (const k of HOST_ENTRY_FIELDS)
        if (!sameValue(prior[k], entry[k]))
          return k === 'draft' ? 'Only the host can publish or unpublish an entry.' : `Only the host can change an entry’s ${k}.`;
      for (const k of HOST_ENTRY_SEO) if (!sameValue(prior.seo?.[k], entry.seo?.[k])) return `Only the host can change an entry’s ${k}.`;
      if (prior.draft === false && !sameValue(prior, entry)) return HOST_PUBLISHED_ENTRY;
    }
  }
  return null;
}

/**
 * How many elements one guest batch may add to the pages and the header and footer. Copies can each double what the
 * next copies, batch after batch, so the project only ever grows a little at a time from guests' edits.
 */
export const GUEST_BATCH_MAX_NEW_ELEMENTS = 2_000;

/** The elements on the site's pages and in its header and footer. */
function elements(state: ProjectState): number {
  let n = 0;
  for (const { owner, tree } of allTrees(state)) if (owner.kind === 'page' || owner.kind === 'shell') n += Object.keys(tree.nodes).length;
  return n;
}
