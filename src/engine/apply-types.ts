/** The result and context types every operation handler shares (see apply.ts). */
import type { NodeTree, ProjectState } from '@shared/types';
import type { SourceSyncGrant } from './sources';
import type { EntryAddress, ArchivesAtStart } from './collections';
import type { ComponentImport } from './component-package';
import type { ReviewBaseline } from './translation-review';

export type OpResult = Record<string, unknown>;

/**
 * What the editor's Copy holds: a detached copy of one page subtree as it was when copied, with the names of
 * the components, pages, images and site styles it refers to, so a paste can say which one has gone since.
 * The open session keeps it in memory; it is never saved.
 */
export interface Clipboard {
  id: string;
  /** The page it was copied from. */
  pageId: string;
  /** The copied subtrees; its roots are the copied nodes (siblings, when several were copied together), in page order. */
  tree: NodeTree;
  /** Placed components: name, and the property schema and slots the copied content was written for. */
  components: Record<string, { name: string; contract: string }>;
  pages: Record<string, string>;
  assets: Record<string, string>;
  /** Library documents its links go to, by name. */
  documents?: Record<string, string>;
  /** The library videos it plays (#1899), by ID, each with its name when copied. */
  videos?: Record<string, string>;
  /** The library recordings its audio players play (#1945), by ID, each with its name when copied. */
  recordings?: Record<string, string>;
  /** Collections whose index its links go to, by name. */
  collections?: Record<string, string>;
  /** Collection entries its links go to (#2764), in text or a link field, each with its title when copied. */
  entries?: Record<string, string>;
  /** The library SVGs it shows as icons (#2112), by ID, each with its name when copied. */
  icons?: Record<string, string>;
}

/** State an operation can read that is not part of the project: what the editor has recently copied. */
export interface ApplyContext {
  clipboards?: readonly Clipboard[];
  /**
   * The operations are the batch's own to keep and change: the caller made them for this batch alone, holds nothing
   * in them it will read again, and none of them holds anything of the state (a check of an import's plan that is
   * thrown away after). applyOperations then takes them as they are rather than copying them first. The state it is
   * given is never changed either way.
   */
  ownOperations?: boolean;
  /** List item fields the batch sets itself (see explicitItemFields). applyOperations fills it. */
  explicitItemFields?: ReadonlySet<string>;
  /**
   * The batch's asset use counts (assetUsages), shared by a run of removals so a bulk cleanup walks the site once.
   * Deleting an image record changes no count; any other edit may, so applyOperations forgets the counts before
   * every operation that is not a removal, and a font removal forgets them after it. The counts are kept only for
   * the draft they were made from. applyOperations fills it.
   */
  assetUses?: { state?: ProjectState; counts?: Record<string, number> };
  /**
   * The addresses in use when the batch began, lowercased: page routes and old addresses kept working. A page moved
   * from an address outside it only passed through (a swap through a spare address, a parent moved before its
   * child), was never served there, and keeps nothing at it. applyOperations fills it.
   */
  addressesAtStart?: ReadonlySet<string>;
  /** A component package the editor read and checked, which a `component.import` in the batch names (see component-package.ts). */
  componentImport?: ComponentImport;
  /**
   * The parts and slots each code source of the batch shows, as the code check reads them from its syntax tree (the
   * session reads them before it applies the batch): createCode and updateSource declare them at once, so later
   * operations of the same batch can fill a slot or style a part the code just gained. Without it, none are declared.
   * A theme switch and a theme update read it for the code components they change too (`shown`: the slot props the
   * code renders or hands on; `styled`: the parts a placement's styles reach; `lists`: the list each part styled one
   * item at a time repeats over), to report content or styles a placement holds that the new code would not show;
   * without it, code is not judged.
   */
  codeNames?: (source: string) =>
    | {
        parts: readonly string[];
        slots: readonly string[];
        shown: readonly string[];
        styled: readonly string[];
        lists?: Readonly<Record<string, string>>;
      }
    | null
    | undefined;
  /**
   * The addresses visitors reached each collection entry at when the batch began, lowercased, with that entry's ID
   * (see entryAddressesInUse): an entry keeps an old address working only when it was one of these. An entry removed
   * for another hands its old addresses on to it here, for the rest of the batch. applyOperations fills it.
   */
  entryAddressesAtStart?: Map<string, EntryAddress>;
  /**
   * The addresses of collections' archive pages visitors had when the batch began (see archiveAddressesInUse), worked
   * out the first time a collection moves: a collection that moves keeps only these old addresses working, not ones it
   * passed through in the batch. A collection removed in the batch takes its own out. applyOperations fills it.
   */
  archivesAtStart?: ArchivesAtStart;
  /**
   * A sync of an external source (see engine/sources.ts), which only the main process's sync gives: never an edit,
   * never the assistant. The batch's entry operations may write that one synced collection's entries.
   */
  sourceSync?: SourceSyncGrant;
  /** The linked pages with what the batch's deletions did to their links, for the translation review (#5937). applyOperations fills it. */
  reviewBaseline?: ReviewBaseline;
  /**
   * Times a step of the batch (the main process's timing marks, scripts/perf): called as the step starts, and what it
   * returns as it ends. Unset, nothing is timed.
   */
  span?: (name: string) => () => void;
  /**
   * Who made the batch: the main process's word, from the trusted source of the commit (an AI run is 'ai'), never
   * anything an operation says. Each project component the batch creates records it as its provenance's createdBy;
   * a component that was already in the project keeps what it has. Unset, the batch is the user's.
   */
  author?: 'user' | 'ai';
  /**
   * The batch is a live session guest's (the main process's word, never an operation's): an entry it adds takes no
   * author of the directory it was not given, a collection's default author included (#4327).
   */
  guest?: boolean;
  /**
   * The batch is a contributor's decision (an editorial proposal approved or accepted, the main process's word): like a
   * guest's, its new titles leave entries' addresses where they are, which are the host's (#6936).
   */
  editorial?: boolean;
}
