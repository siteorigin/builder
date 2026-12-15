/** External data sources, and the table and token files chosen for import. Part of `@shared/api`. */
import type { SourceTable } from '../csv-source';
import type { FeedChoice } from '../feed-source';
import type { Op } from '../ops';

/** An external source's settings as the Connect dialog saves them: `source.upsert`, whole. */
export type SourceSettingsDraft = Omit<Op<'source.upsert'>, 'type'>;

/**
 * The links in a source's records whose address an entry cannot keep (script, or a relative one with no page to read it
 * from): their words are kept as plain text. How many, how many records have one, and the titles of the first few of
 * those (none when a converter read them).
 */
export interface SourceDroppedLinks {
  count: number;
  records: number;
  titles: string[];
}

/** The records whose text was longer than an entry holds and was cut to fit (#5577): how many, and the titles of the first few. */
export interface SourceCutText {
  records: number;
  titles: string[];
}

/**
 * The records whose text had words struck through at the source, which an entry's text writes in words (#6241): how
 * many, and the titles of the first few, so the author can check each reads as meant.
 */
export interface SourceStruckText {
  records: number;
  titles: string[];
}

/**
 * The pictures a sync left out (#5636), each for a reason of its own (it would not load, or is no picture a sync takes):
 * how many, how many records showed one, and the titles of the first few of those, whose entries were written without
 * them.
 */
export interface SourceMissingPictures {
  count: number;
  records: number;
  titles: string[];
}

/** What a Test of a source's settings found: the first few records as the source sent them and as entries, and what a sync would do. */
export type SourceSampleResult =
  | {
      ok: true;
      raw: unknown[];
      records: unknown[];
      total: number;
      created: number;
      updated: number;
      unchanged: number;
      unpublished: number;
      removed: number;
      kept: number;
      droppedLinks?: SourceDroppedLinks;
      cutText?: SourceCutText;
      struckText?: SourceStruckText;
      /** A sheet's: the table its records were read from (#4556). */
      table?: SourceTable;
      /** A website's: the feeds its page names, and which was read (#4557). */
      feeds?: FeedChoice;
    }
  /**
   * `raw`: the first few records as the source sent them, when it answered before the Test failed. `reply`: a REST or
   * GraphQL source's reply, when it had no list of records where the settings say. `table`: a sheet's table, when its
   * records were read from one before the Test failed (#4556), so its columns can be chosen. `feeds`: the feeds a
   * website's page names, when it was read before the Test failed (#4557), so another can be chosen. `stoppedOn`: the
   * record the mapping refused, when the failure names one (#6232).
   */
  | {
      ok: false;
      message: string;
      code?: string;
      raw?: unknown[];
      reply?: SourceReply;
      table?: SourceTable;
      feeds?: FeedChoice;
      stoppedOn?: SourceStoppedOn;
    };

/**
 * The record a failed Test's mapping refused (#6232): where it is among those the source sent (from 0), and the record
 * as the source sent it, shortened and kept from secrets as the first few are, so one past them is seen as well as named.
 */
export interface SourceStoppedOn {
  index: number;
  record: unknown;
}

/**
 * A reply a source sent with no list of records where its settings say (#3048), shortened to read (`clipped` when
 * anything was left out) and with every secret taken out, and the paths of the lists of records in it ('' for a reply
 * that is itself one).
 */
export interface SourceReply {
  value: unknown;
  paths: string[];
  clipped: boolean;
}

/**
 * How a source's syncs in the editor last went (#1859): when one last brought its records in, and the failure of any
 * sync since, which a later one that succeeds clears. Times are ISO 8601; `code` is one of SOURCE_SYNC_FAILURES.
 */
export interface SourceSyncStatus {
  lastSuccessAt?: string;
  /** What the last sync that succeeded changed (#3064): its counts only, never what the source sent. */
  lastCounts?: SourceSyncCounts;
  lastFailure?: { at: string; code: string };
  /** How the next sync asks the source whether anything changed (#4558). The main process's alone: never sent to the editor. */
  cache?: SourceSyncCache;
}

/**
 * The validators the last sync that read a source whole got with its one reply (#4558), sent back on the next sync as
 * `If-None-Match` and `If-Modified-Since`, only while `basis` is still the digest of the source's settings, the secrets
 * it signs in with and its collection as that sync left them. `records`: how many records that reply held.
 */
export interface SourceSyncCache {
  etag?: string;
  lastModified?: string;
  basis: string;
  records: number;
}

/** How many entries a sync that succeeded added, changed, made drafts, deleted, kept or left alone, and pictures it added. */
export interface SourceSyncCounts {
  created: number;
  updated: number;
  unchanged: number;
  unpublished: number;
  removed: number;
  kept: number;
  images: number;
}

/**
 * What a sync that found no records would take from the website (#6231): every entry the source brought before, made a
 * draft or deleted, as its settings say. A changed filter or a fault at the source reads just like records withdrawn on
 * purpose, so nothing is changed until the author allows it.
 */
export interface SourceWithdrawal {
  /** Names this very withdrawal, of these settings: a sync given it goes ahead only while it would still make the same one. */
  token: string;
  removal: 'unpublish' | 'remove';
  /** The entries it would make drafts, or delete, and how many of them are published now. */
  entries: number;
  published: number;
  /** The titles of the first few, in the collection's order. */
  titles: string[];
}

/** What a sync of a source changed, or why it changed nothing. */
export type SourceSyncResult =
  | (SourceSyncCounts & {
      ok: true;
      revision: number;
      /** The collection's order was written to follow the order the source gave its records in (#2245). */
      reordered?: boolean;
      droppedLinks?: SourceDroppedLinks;
      cutText?: SourceCutText;
      struckText?: SourceStruckText;
      /** The pictures left out, whose entries were written without them (#5636). */
      missingPictures?: SourceMissingPictures;
      /** The source answered `304 Not Modified` (#4558): it has what the last sync read, so nothing was read or written. */
      notModified?: true;
      /** What the next sync asks the source with (#4558): the main process's alone, never sent to the editor. */
      cache?: SourceSyncCache;
      /** When the source may be synced from the editor again (#4558), as milliseconds since the epoch. */
      cooldownUntil?: number;
    })
  | {
      ok: false;
      message: string;
      code?: string;
      /** When the source may be synced from the editor again (#4558): with `code: 'cooldown'`, the sync was not tried. */
      cooldownUntil?: number;
      /** With `code: 'no-records'` (#6231): what the sync would have withdrawn, for the author to allow. */
      withdrawal?: SourceWithdrawal;
    };

/**
 * The props a code component's code takes from $props() that a property could set, in the order the code takes them,
 * with the default it writes for each as a literal value (main/codecheck.ts codePropsTaken). `handed` says the code
 * hands the props object on, where a property may be read without the check seeing it.
 */
export interface CodePropsTaken {
  /**
   * `computed` says the code writes a default that is not a literal value (`= format(price)`). `at` is where a default
   * written as one text, number or on/off literal stands in the source checked (start and end offsets).
   */
  props: Array<{ name: string; default?: { value: unknown; at?: [number, number] }; computed?: boolean }>;
  handed: boolean;
  /** The props the component's variant axes arrive in: never properties, whether the code takes them or not. */
  axes: string[];
  /**
   * Where props can be added to the code (#5239): present only when its script takes `$props()` once, destructured
   * with no type written on it. `at` is the destructuring's braces (start and end offsets in the source checked),
   * `last` the end of the last prop it takes by name, `rest` the start of its `...rest`, and `names` every name the
   * script and markup declare or read anywhere, which a new prop's name must not repeat.
   */
  pattern?: { at: [number, number]; last?: number; rest?: number; names: string[] };
  /**
   * Where the code takes its props, typed or not (#5954): the offset of each name it takes, where it is destructured or
   * first read from the whole props object, and of the `$props` it calls (once). For showing a line; `pattern` says where props can be written.
   */
  where?: { props: Record<string, number>; call?: number };
  /**
   * Checked against properties (the editor's draft): each declared prop whose code writes a literal default, with the
   * property's default it was checked against and whether the two are the same by the test the check's warning uses,
   * or null when they cannot be compared (a copyright line's year, a draft default the code can't be given).
   */
  compared?: Array<{ name: string; against: unknown; same: boolean | null }>;
}

/** The manifest a code component's source is checked against in the code editor (see BuilderApi.project.validateSource). */
export interface SourceManifest {
  /** The component being edited, for its variant axes and, without `properties`, its stored properties. */
  definitionId?: string;
  /** The properties as edited, not yet saved (the editor's draft, which may not be complete). */
  properties?: Record<string, unknown>;
}

/** A file chosen for its rows: its name and text; or `ok: false`, with why it can't be read (none when nothing was chosen). */
export type ChosenTableFile = { ok: true; name: string; text: string } | { ok: false; message?: string };

/**
 * A design tokens file (#5371) or Figma variables export (#5375) chosen to import into Site styles: its name, its text
 * and its size on disk in bytes, or why it can't be read.
 */
export type ChosenTokenFile = { ok: true; name: string; text: string; bytes: number } | { ok: false; message?: string };
