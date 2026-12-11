/**
 * The kinds of source the sync worker can read, by the name a source's settings give (`adapter`): a REST or GraphQL
 * API, Contentful, Sanity, Strapi, WordPress, Storyblok (#5366), Directus, Ghost (#5361), a Google Sheet or CSV link (#4556), a Notion data source (#5367) and an Airtable table (#5365), each with the platform's own fetch
 * and no package to install. Each reads every record its source has as the source sends it; the records are then put in
 * the shape of entries by the source's mapping over the kind's own reading of them (see mapping.ts), or by the
 * author's converter. A source of a kind not here fails its sync with `adapter-unavailable`.
 */
import type { SourceConfig, SourceMapping } from '@shared/types';
import type { SourceTable } from '@shared/csv-source';
import type { FeedChoice } from '@shared/feed-source';
import type { SafeFetch } from '../safe-fetch';
import type { NormalizedRecord, SyncFailure } from './protocol';
import type { Transport } from './transport';

/** A reader's reason for failing, from the fixed list the main process puts in words; `detail` is kept short and is taken out of nothing. */
export class AdapterError extends Error {
  constructor(
    public readonly code: SyncFailure,
    public readonly detail?: string,
    /** The reply read, when it is what was wrong: one with no list of records where the settings say. */
    public readonly reply?: unknown
  ) {
    super(code);
  }
}

/** Where the hosted services are asked, which tests point at a server of their own. */
export interface AdapterEnv {
  endpoints?: { contentful?: string; sanity?: string; notion?: string; storyblok?: string; airtable?: string };
}

export interface ReadContext {
  config: SourceConfig;
  /** The secrets the settings name, by name. */
  secrets: Readonly<Record<string, string>>;
  signal: AbortSignal;
  /** The source's own server, and only it. */
  transport: Transport;
  env: AdapterEnv;
  /**
   * The mapping its records are put in shape by, when they are (never a converter's read, nor one the assistant inspects):
   * a kind may read what only some mappings ask for, such as a Notion page's text (#5368), only when this one does.
   */
  mapping?: Readonly<SourceMapping>;
  /**
   * The web as a kind that signs in with nothing reads it (a sheet's file, #4556): every address on the way checked as
   * public. Never given a source's credentials.
   */
  safeFetch?: SafeFetch;
  /** Told the table a sheet's records were read from, for a Test to show (#4556). */
  table?(table: SourceTable): void;
  /** Told the feeds a website's page names and which was read, for a Test to show (#4557). */
  feeds?(choice: FeedChoice): void;
}

export interface SourceAdapter {
  /**
   * The one origin its server is at, from its settings: every request of a sync (pages, redirects, a converter's own)
   * goes there and nowhere else.
   */
  origin?(config: SourceConfig, env: AdapterEnv): string;
  /**
   * Whether the source's records are read with one GET request and no other, so a `304 Not Modified` to it says the
   * whole source is as the last sync read it (#4558). A kind that may read more than one page never is: a page past the
   * first may change while the first does not.
   */
  conditional?(config: SourceConfig): boolean;
  /**
   * Whether it reads its records itself, through `safeFetch`, and never through the transport: a converter of its
   * records may convert them, but never asks its server for more.
   */
  ownFetch?: boolean;
  /** Its records are rows of text cells (a sheet's): a blank cell is a value not given, never one of the wrong type. */
  blankCells?: boolean;
  /**
   * Its records leave out a field that is empty and a checkbox that is not ticked (an Airtable table's, #5365): a
   * true-or-false field mapped to a field a record leaves out is false, never its own default.
   */
  omitsFalse?: boolean;
  /** The headers every request carries: its credentials, filled in. */
  headers?(config: SourceConfig, secrets: Readonly<Record<string, string>>): Record<string, string>;
  /**
   * Every record the source has, as it sent them (with links between them resolved), read in full. A read that fails
   * part way (a page of results that would not load) rejects, so no record ever looks removed because it was not read.
   */
  items?(ctx: ReadContext): Promise<unknown[]>;
  /**
   * The web address of the page a record (as `items` gave it) is shown on, which the relative links in its formatted
   * text are read from: a WordPress post's own. Absent, or undefined for a record: they cannot be read.
   */
  pageOf?(item: unknown): string | undefined;
  /** A reader that puts its records in shape itself (a test's fixture). */
  read?(config: SourceConfig, secrets: Readonly<Record<string, string>>, signal: AbortSignal): Promise<NormalizedRecord[]>;
}
