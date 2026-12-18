import { createContext, type ReactNode } from 'react';
import type { ComponentDefinition } from '@shared/types';
import { propLinkPairs } from '@engine/tree';
import { type PendingEdit } from '../../store';

export const MOVE_PENDING_MS = 3000;

/**
 * Whether the component whose fields these are draws its links so their clicks can be counted (countsLinks): the
 * Inspector says so for an instance's properties; everywhere else a link is drawn by the site's own Link.
 */
export const CountsLinks = createContext(true);

/**
 * Whether a link to a draft page, among the fields shown here, stops the website export (draftStopsAt): the Inspector
 * and the writer's entry details say where they are.
 */
export const DraftStops = createContext<(pageId: string) => boolean>(() => false);

/** A value as the project holds it now, and the revision it was read at. */
export interface ReadValue {
  value: unknown;
  revision: number;
}

/** A one-click fix offered under a field's problem, such as hiding a button that has no link. */
export interface FieldAction {
  label: string;
  run: () => void;
}

/** What the editor says about one field of a list item: a note under it, or a problem that also marks the item. */
export interface ListItemNote {
  field: string;
  hint?: ReactNode;
  error?: string;
  /** A fix for the problem, or a way to where the field's value is styled (a picture's focus point), offered under it. */
  action?: FieldAction;
}

/** What the editor says about one list item: a note for each of its fields that has one, and a word on its row. */
export interface ListItemNotes {
  fields: ListItemNote[];
  /** Said on the row under its name, open or closed: that its picture has a focus point of its own (#4094). */
  meta?: string;
  /**
   * Said on the row under its name while it is closed: what the item is, such as a form question's kind (#5851), or
   * where a menu link goes when its label doesn't say (#5926).
   */
  summary?: string;
  /** Its parts hidden by the item's own styles, each with the sizes, said on the row open or closed (#6434). */
  hidden?: ListItemHidden[];
}

/** A part of a list item its own styles hide. */
export interface ListItemHidden {
  partId: string;
  /** The part and the sizes ("Picture hidden on phone"). */
  text: string;
  /** The sizes alone, where there is room for little else: "Phone"; empty at every size. */
  tag: string;
  /** Hidden at the size the preview shows now. */
  here: boolean;
  /** The way to the setting that hides it, offered at the top of the open row. */
  action?: FieldAction;
}

/**
 * An edit to a list: `repair` is an explicit fix the inspector offers, its own undo step under `label`. `pick` adds
 * library images in order and takes away the sample rows in `replace` (those the author was shown), as one undo step;
 * it resolves to the rows it added and how many it replaced, or null when nothing changed.
 */
export type ListOp =
  | {
      kind: 'insert';
      item?: Record<string, unknown>;
      /** Where it goes: the end of the list without one. */ index?: number;
      /** The project revision `index` was counted on: the insert is refused once the project has moved on. */ revision?: number;
    }
  | { kind: 'pick'; assetIds: string[]; replace: string[] }
  | { kind: 'remove'; itemId: string; /** The row's name, for the notice that offers Undo. */ title?: string }
  | {
      kind: 'move';
      itemId: string;
      /** Where the row lands, counted in the list after the move. */ index: number;
      /** The rows under it that go with it, in order, landing just after it (a menu link's submenu, see ListEditor's `submenus`). */
      with?: string[];
      /** Rows whose `sub` switch goes off in the same step, so they stay at the top level of the menu. */ top?: string[];
      /** The project revision the move was planned on: it is refused once the project has moved on. */ revision?: number;
    }
  | { kind: 'field'; itemId: string; field: string; value: unknown; edit?: PendingEdit }
  | { kind: 'repair'; itemId: string; field: string; value: unknown; label: string; revision?: number };

/** A request to open one list item, named by `seq` so the same item can be opened again. */
export interface ListReveal {
  seq: number;
  itemId: string;
}

/**
 * What a design's link property is told of its words, where another property holds them (propLinkPairs): a link's own
 * words, or for an object the pairs of its fields. `valueOf` reads a property as the site shows it.
 */
export function propWords(
  def: ComponentDefinition,
  name: string,
  valueOf: (prop: string) => unknown
): { linkWords?: string; fieldLinks?: LinkPairs } {
  const type = def.properties[name]?.type;
  if (type === 'object') return { fieldLinks: propLinkPairs(def, { object: name }) };
  const text = type === 'link' ? propLinkPairs(def).find((p) => p.link === name)?.text : undefined;
  const words = text === undefined ? undefined : valueOf(text);
  return typeof words === 'string' ? { linkWords: words } : {};
}

/** Item fields that are one link's visible text and its destination (see itemLinkPairs). */
export type LinkPairs = ReadonlyArray<{ text: string; link: string }>;

/** The words an item's link field shows, where another of its fields holds them (itemLinkPairs). */
export function pairedWords(
  pairs: LinkPairs | undefined,
  fields: Record<string, { default?: unknown }>,
  item: Record<string, unknown>,
  link: string
): string | undefined {
  const text = pairs?.find((p) => p.link === link)?.text;
  if (text === undefined) return undefined;
  const words = Object.hasOwn(item, text) ? item[text] : fields[text]?.default;
  return typeof words === 'string' ? words : undefined;
}

/** A way to fill a list in one step from elsewhere in the project, offered under it (the footer's links from the header menu). */
export interface ListFill {
  /** Names the list it fills, the same for every editor that shows that list. */
  id: string;
  /** What its button says. */
  label: string;
  /** Said under the button: what it does to the rows already here. */
  note: string | null;
  /** Why there is nothing to do now (the list already holds what it would bring), or null when there is. */
  blocked: string | null;
  /**
   * Make the change: settles once it has been applied or refused. Just before it is made, `refused()` says whether
   * a row's field keeps text it refused (and points the author at it), so the change waits for that to be settled.
   */
  run: (refused: () => boolean) => Promise<unknown>;
}

/**
 * A list whose order is chosen elsewhere (the header menu, which can follow the Pages order): the control for that
 * choice, shown over its rows, and while the order is not the author's to set here, why its rows offer no move.
 */
export interface ListOrder {
  /** The control, or one made with the ID of the note that says why moves are locked, to be described by it. */
  control: ReactNode | ((lockedNoteId: string | undefined) => ReactNode);
  locked: string | null;
}
