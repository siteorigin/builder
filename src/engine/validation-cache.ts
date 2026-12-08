import { listThemes } from '@catalogue/index';
import { generationDay } from '@generator/collection-query';
import { cardKey, cardLinkChecker, cardLinkProblems, type CardProblem } from '@engine/card-links';
import { sameValue } from '@shared/same';
import type { NodeTree, OwnerRef, PageDoc, ProjectState } from '@shared/types';
import { allTrees } from './tree';

/** One document's tree as validation checks it (see allTrees). */
export interface CheckedTree {
  owner: OwnerRef;
  tree: NodeTree;
  label: string;
}

/**
 * How one validation of a state works out its parts: each afresh, or kept from an earlier state's (ValidationCache).
 * `shared` is a part that reads no page's tree; `tree` is one document's part, which reads that tree and what a shared
 * part may read, and is not kept when `keeps` says its value read more; `cards` are the state's card link problems.
 */
export interface Keeper {
  shared<T>(key: string, compute: () => T): T;
  tree<T>(t: CheckedTree, key: string, compute: () => T, keeps?: (value: T) => boolean): T;
  /**
   * A part that reads no page's tree and nothing of the state but `reads`, each compared by identity: kept from one
   * state to the next while every one of them is the same and the same theme packs are loaded, whatever else changed.
   */
  sharedReading<T>(key: string, reads: readonly unknown[], compute: () => T): T;
  /**
   * One document's part that reads its tree, its owner and name, and nothing of the state but `reads`: kept from one
   * state to the next while the tree is the very same object and every one of `reads` is the same, under the same
   * theme packs, whatever else changed (another page renamed, a collection entry edited, #4292). A value `local` says
   * read more than that is kept only as `tree` keeps it. A collection's layout is never kept.
   */
  treeReading<T>(t: CheckedTree, key: string, reads: readonly unknown[], compute: () => T, local?: (value: T) => boolean): T;
  readonly cards: CardProblem[];
}

/** A keeper that keeps nothing: every part worked out from the state, as a validation of a state on its own is. */
export function freshKeeper(state: ProjectState): Keeper {
  let cards: CardProblem[] | undefined;
  return {
    shared: (_key, compute) => compute(),
    tree: (_t, _key, compute) => compute(),
    sharedReading: (_key, _reads, compute) => compute(),
    treeReading: (_t, _key, _reads, compute) => compute(),
    get cards() {
      return (cards ??= cardLinkProblems(state));
    }
  };
}

/** What a state's checks read beyond the pages' trees: one object for states that read the same, holding the parts kept for it. */
interface Context {
  kept: Map<string, unknown>;
}

/** A part kept by what it reads (Keeper.sharedReading, Keeper.treeReading), under the theme packs it was worked out with. */
interface Reading {
  themes: unknown;
  reads: readonly unknown[];
  value: unknown;
}

const sameReads = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

const TREE_FIELDS = new Set(['nodes', 'rootIds']);

/** Whether two pages are the same in every field but their tree: an edit of a page's content copies the page whole. */
function samePageFields(a: PageDoc, b: PageDoc): boolean {
  const ka = Object.keys(a).filter((k) => !TREE_FIELDS.has(k));
  const kb = Object.keys(b).filter((k) => !TREE_FIELDS.has(k));
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i++)
    if (ka[i] !== kb[i] || !sameValue((a as unknown as Record<string, unknown>)[ka[i]], (b as unknown as Record<string, unknown>)[kb[i]]))
      return false;
  return true;
}

const sameKeys = (a: string[], b: string[]) => a.length === b.length && a.every((k, i) => k === b[i]);

/**
 * Whether two states give every check the same context: each part of the project but its pages the very same object
 * (the site with its shared header and footer, the components, collections, library, site styles and the rest), the
 * same pages in the same order, and each page that is not the same object the same in every field but its tree.
 */
function sameContext(a: ProjectState, b: ProjectState): boolean {
  const ka = Object.keys(a);
  if (!sameKeys(ka, Object.keys(b))) return false;
  for (const k of ka)
    if (k !== 'pages' && (a as unknown as Record<string, unknown>)[k] !== (b as unknown as Record<string, unknown>)[k]) return false;
  if (a.pages === b.pages) return true;
  const ids = Object.keys(a.pages);
  if (!sameKeys(ids, Object.keys(b.pages))) return false;
  for (const id of ids) if (a.pages[id] !== b.pages[id] && !samePageFields(a.pages[id], b.pages[id])) return false;
  return true;
}

/**
 * What a session keeps of validation from one state to the next, so an edit checks again only the documents it changed
 * (#966). A kept part is used again only for the very same document object, under the same owner and name, while the
 * state's context is the one it was worked out in: every part of the project but the pages' trees the same
 * (sameContext), the same theme packs loaded, and the same cards rendering as their plain containers (a placement on
 * one page can break the card of a design other pages show). A collection's layout is never kept: the generator marks a
 * stored layout as it reads it, so a later check of one may read it otherwise. A part that says what it reads
 * (sharedReading, treeReading) is kept apart from the context, while what it reads is the same. Only states that are
 * never changed after they are made come here, as the session's are.
 */
export class ValidationCache {
  private keepers = new WeakMap<ProjectState, { keeper: Keeper; themes: unknown; context: Context }>();
  private last?: { state: ProjectState; themes: unknown; cards: string; context: Context };
  /** Each tree's parts kept in a context, and whether advice (adviceValidation) was worked out for it there (advised). */
  private trees = new WeakMap<NodeTree, { context: Context; kept: Map<string, unknown>; advised?: boolean }>();
  /** The parts kept by what they read (Keeper.sharedReading): one each, the last worked out. */
  private readings = new Map<string, Reading>();
  /** Each tree's parts kept by what they read (Keeper.treeReading), under their owner and name. */
  private treeReadings = new WeakMap<NodeTree, Map<string, Reading>>();
  /** Each tree's card link problems, which read only that tree and the components. */
  private cardTrees = new WeakMap<NodeTree, { components: ProjectState['components']; key: string; problems: CardProblem[] }>();

  /** The theme packs loaded and the day archives are listed on (#4227: an index listing entries by date has others on another), as one token. */
  private loaded?: { packs: unknown; day: string };

  /** The keeper for `state`, the same for each of its validations while the same theme packs are loaded, on the same day. */
  keeper(state: ProjectState): Keeper {
    const [packs, day] = [listThemes(), generationDay(state)];
    if (this.loaded?.packs !== packs || this.loaded.day !== day) this.loaded = { packs, day };
    const themes = this.loaded;
    const known = this.keepers.get(state);
    if (known?.themes === themes) return known.keeper;
    const cards = this.cardProblems(state);
    const broken = JSON.stringify([...new Set(cards.flatMap((p) => p.cards.map(cardKey)))].sort());
    const last = this.last;
    const context: Context =
      last && last.themes === themes && last.cards === broken && sameContext(last.state, state) ? last.context : { kept: new Map() };
    this.last = { state, themes, cards: broken, context };
    const keeper: Keeper = {
      cards,
      shared: (key, compute) => kept(context.kept, key, compute),
      tree: (t, key, compute, keeps) => {
        if (t.owner.kind === 'template' || t.owner.kind === 'archive') return compute();
        let entry = this.trees.get(t.tree);
        if (!entry || entry.context !== context) this.trees.set(t.tree, (entry = { context, kept: new Map() }));
        return kept(entry.kept, `${key}|${t.owner.kind}:${t.owner.id}|${t.label}`, compute, keeps);
      },
      sharedReading: (key, reads, compute) => {
        const known = this.readings.get(key);
        if (known && known.themes === themes && sameReads(known.reads, reads)) return known.value as ReturnType<typeof compute>;
        const value = compute();
        this.readings.set(key, { themes, reads, value });
        return value;
      },
      treeReading: (t, key, reads, compute, local) => {
        if (t.owner.kind === 'template' || t.owner.kind === 'archive') return compute();
        const at = `${key}|${t.owner.kind}:${t.owner.id}|${t.label}`;
        const known = this.treeReadings.get(t.tree)?.get(at);
        if (known && known.themes === themes && sameReads(known.reads, reads)) return known.value as ReturnType<typeof compute>;
        // A value that read more than `reads` is kept with the context, as `tree` keeps it.
        return keeper.tree(
          t,
          key,
          () => {
            const value = compute();
            if (!local || local(value)) {
              let parts = this.treeReadings.get(t.tree);
              if (!parts) this.treeReadings.set(t.tree, (parts = new Map()));
              parts.set(at, { themes, reads, value });
            }
            return value;
          },
          (value) => !!local && !local(value)
        );
      }
    };
    this.keepers.set(state, { keeper, themes, context });
    return keeper;
  }

  /**
   * Record that the advice of `state` (adviceValidation, with this cache) has been worked out: each of its documents'
   * parts are kept for the next state validated in the same context (unadvised).
   */
  advised(state: ProjectState): void {
    const context = this.keepers.get(state)?.context;
    if (!context) return;
    for (const t of allTrees(state)) {
      const entry = this.trees.get(t.tree);
      if (entry?.context === context) entry.advised = true;
    }
  }

  /**
   * How many of `state`'s documents a validation of its advice would check afresh (#4292): each one edited since the
   * advice of a state in its context was worked out, and each one a validation in another context (a save gate's
   * candidate, the theme packs loaded again) has checked since. Collection layouts, which are never kept, are not counted.
   */
  unadvised(state: ProjectState): number {
    this.keeper(state);
    const context = this.keepers.get(state)?.context;
    let count = 0;
    for (const t of allTrees(state)) {
      if (t.owner.kind === 'template' || t.owner.kind === 'archive') continue;
      const entry = this.trees.get(t.tree);
      if (!entry || entry.context !== context || !entry.advised) count++;
    }
    return count;
  }

  /**
   * The state's card link problems (cardLinkProblems), each tree's kept while it and the components are the same
   * objects. A pass that meets a definition containing itself reads each tree after the ones before it, so then every
   * tree is read again, in turn, and nothing is kept.
   */
  private cardProblems(state: ProjectState): CardProblem[] {
    const checker = cardLinkChecker(state);
    const trees = allTrees(state);
    const found = trees.map((t) => {
      const key = `${t.owner.kind}:${t.owner.id}|${t.label}`;
      const kept = this.cardTrees.get(t.tree);
      if (kept && kept.components === state.components && kept.key === key) return kept.problems;
      const problems = checker.check(t);
      if (!checker.cycles()) this.cardTrees.set(t.tree, { components: state.components, key, problems });
      return problems;
    });
    return checker.cycles() ? cardLinkProblems(state) : found.flat();
  }
}

/** The value kept under `key`, else worked out and kept (unless `keeps` says otherwise). */
function kept<T>(map: Map<string, unknown>, key: string, compute: () => T, keeps?: (value: T) => boolean): T {
  if (map.has(key)) return map.get(key) as T;
  const value = compute();
  if (!keeps || keeps(value)) map.set(key, value);
  return value;
}

/**
 * What a caller keeps of a check's parts from one project state to the next (engine/validation-cache): a part that
 * reads no page's tree, and one document's part. Without it, each part is worked out.
 */
export interface CheckParts {
  shared<T>(key: string, compute: () => T): T;
  tree<T>(t: { owner: OwnerRef; tree: NodeTree; label: string }, key: string, compute: () => T): T;
}
