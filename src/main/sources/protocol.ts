/**
 * What the main process and the sync worker say to each other (see client.ts and worker.ts), and the records a kind of
 * source reads: each external record put in the shape of a collection entry, with its pictures as addresses the worker
 * fetches. Nothing here is the project's: the worker is given a source's settings and the secrets they name, and
 * nothing else.
 */
import type { SourceReply, SourceStoppedOn } from '@shared/api';
import type { SourceTable } from '@shared/csv-source';
import type { FeedChoice } from '@shared/feed-source';
import type { RichText, SourceConfig, SourceMapping } from '@shared/types';
import type { DraftField, DraftFieldError } from '@shared/sanity-drafts';
import type { DraftAction, DraftFailure, DraftPayload } from './sanity-drafts';
import { ENTRY_TEXT_LIMITS, TEXT_LIMITS } from '@shared/text-limits';
import { checkCanonicalUrl } from '@shared/seo';
import { isArticleAddress } from '@shared/source-links';
import { creditKey, creditTextProblem, MAX_ENTRY_AUTHORS } from '@shared/authors';
import type { Validators } from './transport';
import { createHash } from 'node:crypto';

/**
 * A picture a record shows, at an address on the web. One the source names but cannot give (#5661, a Contentful asset
 * not published) is `unavailable`, with no address (`url` empty) and who it is in `id`: the sync never fetches it, and
 * leaves it out as it leaves out a picture that will not load (#5636).
 */
export interface SourceImage {
  url: string;
  /** Who it is, when its address changes on every read (a signed link): a version or digest. Absent: its address. */
  id?: string;
  /** A picture the source names but gives no file for: its `url` is empty, and `id` says who it is. */
  unavailable?: true;
  /** What to call it in the library. */
  name?: string;
  /** Its alternative text, for an image field. */
  alt?: string;
}

/** A picture in a record's fields: `featuredImage`, or the value of an image field. */
export interface SourceImageRef {
  $image: SourceImage;
}

/**
 * One external record, as an entry of the collection it is synced into. Every detail it leaves out is cleared on the
 * entry (a sync writes the whole record), except its address and date, which a new entry is given and an entry keeps.
 */
export interface NormalizedRecord {
  /** Its ID in the source: what the entry is matched to on every sync. */
  externalId: string;
  title: string;
  slug?: string;
  /** YYYY-MM-DD. */
  publishedAt?: string;
  updatedAt?: string;
  /** Whether the source keeps it unpublished. Absent: it is published. */
  draft?: boolean;
  /**
   * Its byline (#6184): each name it credits, written out, in the source's order. One line each, no name twice (as
   * creditKey compares them), at most MAX_ENTRY_AUTHORS. Absent: it credits no one, and its entry's byline is cleared.
   */
  authors?: string[];
  excerpt?: string;
  featuredImage?: SourceImageRef;
  /** Term IDs by taxonomy ID, among the collection's own terms. */
  terms?: Record<string, string[]>;
  /** How search engines and link previews show its page. What it leaves out goes back to what the entry's page says. */
  seo?: RecordSeo;
  /** Custom field values by field name; an image field's is a SourceImageRef, and a list field's its rows (ListItem), each picture cell's a SourceImageRef. */
  values?: Record<string, unknown>;
  body?: RichText;
  /**
   * The web address of its own page on the source's site, which the source's links to it go to (see EntrySource.address,
   * #6187). Absent: it has none, or none that can be kept.
   */
  address?: string;
}

/** A record's search settings, as an entry keeps them: its search title, description and canonical address, and noindex. */
export interface RecordSeo {
  title?: string;
  description?: string;
  canonical?: string;
  noindex?: boolean;
  /** Search engines are asked not to follow its links (#6158). */
  nofollow?: boolean;
}

/**
 * A picture the worker fetched for the records that changed: its identity (see imageKey), its type and size, and its
 * bytes. A sync that names a spool gets no bytes in the reply: the worker wrote each picture to the spool as it came,
 * as the file named by its place in the reply's list (spoolFile), so neither process ever holds the whole batch.
 */
export interface SyncImage {
  key: string;
  mime: string;
  ext: string;
  size: number;
  bytes?: Uint8Array;
}

/** The file in a sync's spool that holds the picture at `index` of its reply's list: named by the main process, never by the worker. */
export const spoolFile = (index: number) => `${index}.picture`;

/**
 * Why a sync failed, as the worker reports it: fixed reasons, chosen by the main process's words (see client.ts), and
 * never what the source's server said, which may echo the credential it was sent.
 */
export type SyncFailure =
  | 'adapter-unavailable'
  | 'auth'
  | 'network'
  | 'invalid'
  | 'too-large'
  | 'image'
  | 'converter'
  | 'failed'
  /** A Google Sheet that isn't shared with whoever has its link (#4556). */
  | 'sheet-private';

/** What a list field's rows hold: each cell's kind, by cell name, and the most rows an entry's list takes. */
export interface ListKind {
  type: 'list';
  cells: Record<string, string>;
  max: number;
}

/**
 * The kind of value each of a collection's custom fields holds, by field name: what a mapped value is read as. A list
 * field's is what its rows hold.
 */
export type FieldKinds = Record<string, string | ListKind>;

/** A field's kind by its name alone (`list` for a list's rows). */
export const kindOf = (k: string | ListKind | undefined): string | undefined => (typeof k === 'string' ? k : k?.type);

/** Each of a collection's groupings' terms, their names by term ID, by grouping ID: what a mapped term is matched to. */
export type TermNames = Record<string, Record<string, string>>;

export interface SyncRequest {
  id: number;
  adapter: string;
  config: SourceConfig;
  /** Where its records' details are read from, over its kind's own reading. */
  mapping?: SourceMapping;
  /** The text of its converter, which puts the records in shape instead of the mapping. */
  converter?: string;
  /** The custom fields of the collection it syncs into. */
  fields?: FieldKinds;
  /** The groupings of the collection it syncs into, and their terms. */
  taxonomies?: TermNames;
  /**
   * `sample`: the records read and put in shape, and the first few as the source sent them, with no picture fetched.
   * `inspect`: only the first few as the kind of source reads them, and how many it has, put in no shape at all (its
   * mapping or converter is not run): what the assistant reads to write one (#680).
   */
  mode?: 'sync' | 'sample' | 'inspect';
  /** The secrets the source's settings name, by name: only these. */
  secrets: Record<string, string>;
  /** A sample's pictures' addresses checked as written, never looked up by name (the assistant's test: nothing it wrote is asked anything). */
  offline?: boolean;
  /**
   * Fetch only pictures whose addresses the records the source sent hold, as written (#1964): an AI run's sync of a
   * source put in shape by a converter, which could otherwise make up an address that carries a record's details to a
   * host no one chose.
   */
  imagesFromRecords?: boolean;
  /** The content hash each record had when it was last synced, by external ID: their pictures are not fetched again. */
  known: Record<string, string>;
  /**
   * The validators the last sync's reply came with (#4558), for a sync of a kind read with one request (its adapter's
   * `conditional`), while the project is as that sync left it: a `304` to them answers `notModified`.
   */
  conditional?: Validators;
  /**
   * A folder of the main process's own, empty, for a sync's pictures: each is written there as it is fetched instead of
   * sent in the reply (SyncImage). Left out, the reply carries their bytes.
   */
  spool?: string;
}

/**
 * Editing a Sanity source's documents (#4651): one action, signed in with the secret it edits drafts with and nothing
 * else, at the project's API alone. Its settings are the source's as approved to edit; the details it may change are
 * the ones the main process worked out (sanityDraftFields).
 */
export interface DraftRequest {
  id: number;
  mode: 'draft';
  config: SourceConfig;
  /** The secret it edits drafts with, by name: only it. */
  secrets: Record<string, string>;
  fields: DraftField[];
  /** Where a record the source's query gives has its title, for the list. */
  titlePath: string;
  action: DraftAction;
}

export type DraftReply =
  { id: number; ok: true; draft: DraftPayload } | { id: number; ok: false; code: DraftFailure; errors?: DraftFieldError[] };

/** What the worker is asked, and what it answers. */
export type WorkerRequest = SyncRequest | DraftRequest;
export type WorkerReply = SyncReply | DraftReply;

/** How many records a sample shows as the source sent them. */
export const SAMPLE_SIZE = 3;

/**
 * The links in records' formatted text whose address an entry cannot keep (script, or a relative one with no page to
 * read it from), their words kept: how many, how many records had one, and the places in the list of the first few of
 * those. A converter's are counted only: what it read need not be any one record's.
 */
export interface DroppedLinks {
  count: number;
  records: number;
  first: number[];
}

/** How many records a report of dropped links names. */
export const DROPPED_LINK_RECORDS = 3;

/**
 * The records whose text was longer than an entry holds and was cut to fit (#5577): how many, and the places in the
 * list of the first few. Said beside the records, as DroppedLinks are.
 */
export interface CutText {
  records: number;
  first: number[];
}

/**
 * The records whose formatted text had a passage struck through, written in words since an entry's text has no
 * strikethrough (#6241): how many, and the places in the list of the first few, so the author can check each. Said
 * beside the records, as DroppedLinks are; a converter's are not named.
 */
export interface StruckText {
  records: number;
  first: number[];
}

/**
 * What one block of a record's text costs an entry's limits, whatever shape a converter gave it: its characters and the
 * blocks it makes. Never less than the entry will count, so a text that is cut always fits: a bare string is a block a
 * line, with a character for each line break the entry may put between them (a blank one costs only that), a number a
 * block of its digits, and a code block's language is not text. A converter's bare strings may be cut a little early.
 */
function blockCost(b: unknown): { chars: number; blocks: number } {
  if (typeof b === 'string') {
    const lines = b.split(/\r?\n/);
    return { chars: b.length + lines.length, blocks: lines.filter((l) => l.trim() !== '').length };
  }
  if (typeof b === 'number' || typeof b === 'boolean') return { chars: String(b).length + 1, blocks: 1 };
  if (!b || typeof b !== 'object') return { chars: 0, blocks: 0 };
  const o = b as { type?: unknown; alt?: unknown; caption?: unknown; assetId?: unknown };
  // A picture the source names but gives no file for (#5661) is left out of the entry, so it costs it nothing.
  if (o.type === 'image' && typeof o.assetId === 'string' && o.assetId.startsWith(TEXT_IMAGE) && textImage(o.assetId).unavailable)
    return { chars: 0, blocks: 0 };
  if (o.type === 'image') return { chars: String(o.alt ?? '').length + String(o.caption ?? '').length, blocks: 1 };
  // Every string and number in the block, nested lists and tables included.
  let n = 0;
  const walk = (v: unknown, depth: number, key?: string): void => {
    if (typeof v === 'string') n += key === 'lang' ? 0 : v.length;
    else if (typeof v === 'number') n += String(v).length;
    else if (depth < 12 && v && typeof v === 'object')
      for (const [k, x] of Object.entries(v)) if (k !== 'type' && k !== 'link' && k !== 'assetId') walk(x, depth + 1, k);
  };
  walk(b, 0);
  return { chars: n, blocks: 1 };
}

/**
 * `records` with each one's text cut to the leading blocks an entry holds, as the posts import cuts a long post, so one
 * record's long read never stops every other from syncing (#5577). Done where the records are finished, before their
 * pictures are fetched and their content is hashed, so what is hashed and fetched is what the entry keeps.
 */
export function fitRecordText(records: NormalizedRecord[]): { records: NormalizedRecord[]; cut: CutText | undefined } {
  const cut: CutText = { records: 0, first: [] };
  const fitted = records.map((r, i) => {
    const body = r.body;
    if (!Array.isArray(body)) return r;
    let chars = 0;
    let blocks = 0;
    let n = 0;
    for (const b of body) {
      const w = blockCost(b);
      if (blocks + w.blocks > ENTRY_TEXT_LIMITS.blocks || chars + w.chars > ENTRY_TEXT_LIMITS.chars) break;
      chars += w.chars;
      blocks += w.blocks;
      n++;
    }
    if (n === body.length) return r;
    cut.records++;
    if (cut.first.length < DROPPED_LINK_RECORDS) cut.first.push(i);
    return { ...r, body: body.slice(0, n) };
  });
  return { records: fitted, cut: cut.records ? cut : undefined };
}

/** Whether a worker's report of cut text is one, for a reply of `total` records: its places ascending, the first few named. */
export function isCutText(v: unknown, total: number): v is CutText {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const { records, first } = v as Partial<CutText>;
  if (!Number.isSafeInteger(records) || (records as number) < 1 || (records as number) > total) return false;
  if (!Array.isArray(first) || first.length !== Math.min(records as number, DROPPED_LINK_RECORDS)) return false;
  // The first cut record is at `first[0]`, and the ones after it at least one place apart; room is left for the unnamed.
  return Array.from(first, (i) => i).every(
    (i, n) => Number.isSafeInteger(i) && i >= (n ? first[n - 1] + 1 : 0) && i + ((records as number) - n) <= total
  );
}

/** Whether a worker's report of struck text is one, for a reply of `total` records: shaped as one of cut text is. */
export const isStruckText = (v: unknown, total: number): v is StruckText => isCutText(v, total);

export type SyncReply =
  | {
      id: number;
      ok: true;
      records: NormalizedRecord[];
      images: SyncImage[];
      raw?: unknown[];
      total?: number;
      droppedLinks?: DroppedLinks;
      /** The records whose text was cut to fit an entry (#5577). */
      cutText?: CutText;
      /** The records whose text had a passage struck through, written in words (#6241). */
      struckText?: StruckText;
      /**
       * The pictures left out for a reason of their own (#5636), by identity (imageKey): each was wanted, and none is
       * among `images`. The records that show one are written without it.
       */
      missingImages?: string[];
      /** The source answered `304 Not Modified` to the request's `conditional` (#4558): no records, nothing read. */
      notModified?: true;
      /** The validators of a sync read with one request (#4558), to send on the next. */
      validators?: Validators;
      /** A sample's: the table a sheet's records were read from (#4556). */
      table?: SourceTable;
      /** A sample's: the feeds a website's page names, and which was read (#4557). */
      feeds?: FeedChoice;
    }
  /**
   * A failed sample's `raw`: the first few records as the source sent them, when it answered before the failure. Its
   * `reply`: a REST or GraphQL reply with no list of records where the settings say, shortened (reply-preview.ts). Its
   * `table`: the table a sheet's records were read from, when they were (#4556), so its columns can be chosen. Its
   * `feeds`: the feeds a website's page names, when it was read (#4557), so another can be chosen. Its `stoppedOn`: the
   * record its mapping refused, as the source sent it, when the failure names one (#6232).
   */
  | {
      id: number;
      ok: false;
      code: SyncFailure;
      detail?: string;
      raw?: unknown[];
      reply?: SourceReply;
      table?: SourceTable;
      feeds?: FeedChoice;
      stoppedOn?: StoppedOn;
    };

export type StoppedOn = SourceStoppedOn;

export function isStoppedOn(v: unknown): v is StoppedOn {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const { index } = v as Partial<StoppedOn>;
  return Number.isSafeInteger(index) && (index as number) >= 0 && (index as number) < MAX_RECORDS && Object.hasOwn(v, 'record');
}

/**
 * Whether a worker's report of dropped links is one, for a reply of `total` records read by a converter or not: a
 * converter's names no record, and a mapping's names the first records that had one, in order, with room after them
 * for the rest it counts.
 */
export function isDroppedLinks(v: unknown, total: number, converted: boolean): v is DroppedLinks {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const { count, records, first } = v as Partial<DroppedLinks>;
  if (
    !Number.isSafeInteger(count) ||
    (count as number) < 1 ||
    !Number.isSafeInteger(records) ||
    (records as number) > Math.min(count as number, total)
  )
    return false;
  if (converted ? records !== 0 : (records as number) < 1) return false;
  if (!Array.isArray(first) || first.length !== Math.min(records as number, DROPPED_LINK_RECORDS)) return false;
  for (let n = 0; n < first.length; n++) {
    const i = first[n];
    if (!Number.isSafeInteger(i) || i < (n ? first[n - 1] + 1 : 0)) return false;
  }
  // The last one named leaves a record after it for each one not named.
  return !first.length || first[first.length - 1] + ((records as number) - first.length) < total;
}

/** The most records a sync reads, and the most a record's or a picture's bytes may be. */
export const MAX_RECORDS = 5000;
export const MAX_RECORDS_BYTES = 32 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
/** The most picture bytes one sync brings across. */
export const MAX_IMAGES_BYTES = 128 * 1024 * 1024;
/** The longest a reason's detail may be. */
export const MAX_DETAIL = 300;

/**
 * The origin of a source's server when it is on this computer by its settings (`localhost`, `127.0.0.1` or `[::1]`,
 * over the web), as `new URL(...).origin` writes it, or null. A local API or CMS serves its own pictures there, and a
 * sync reads them at exactly that origin (#3059): its scheme, host as written and port, never another.
 */
export function loopbackOrigin(origin: string): string | null {
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return null;
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) return null;
  return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]' ? u.origin : null;
}

/** `own` when it is a source's origin on this computer (loopbackOrigin), or undefined: what any other value allows is nothing. */
export const ownLoopbackOrigin = (own: string | null | undefined): string | undefined =>
  own && loopbackOrigin(own) === own ? own : undefined;

/** A host written as an IPv4 address, as URL writes every spelling of one. */
const IPV4_HOST = /^\d+\.\d+\.\d+\.\d+$/;

/** Why a picture's address is refused that is no address at all, or none on the web (imageAddressProblem). */
export const UNREADABLE_ADDRESS = 'a picture’s address cannot be read';
export const NOT_WEB_ADDRESS = 'a picture is not at a web address';

/**
 * Why a picture's address is not one a sync fetches, or null: only the web, never this computer or the local network
 * (a source cannot have the app read the author's router or another service on their machine), by the address as
 * written. A name that only resolves to such an address is not caught here. The one exception is `own`, the origin of
 * a source on this computer (loopbackOrigin): a picture at exactly that origin is its own server's.
 */
export function imageAddressProblem(url: string, own?: string | null): string | null {
  const local = 'a picture is on this computer or the local network, which a sync never reads';
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return UNREADABLE_ADDRESS;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return NOT_WEB_ADDRESS;
  if (u.username || u.password) return 'a picture’s address signs in';
  const allowed = ownLoopbackOrigin(own);
  if (allowed !== undefined && u.origin === allowed) return null;
  // Without the root's dot: "localhost." is localhost.
  const host = u.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  const isLocal =
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    (!host.includes('.') && !host.includes(':')) ||
    ((IPV4_HOST.test(host) || host.includes(':')) && isLocalAddress(host));
  return isLocal ? local : null;
}

/**
 * The IPv4 address an IPv6 one carries for a network that translates between the two (NAT64's 64:ff9b::/96, 6to4's
 * 2002::/16), which is where a connection to it ends up; null for any other.
 */
function carriedV4(a: string): string | null {
  const dotted = /^64:ff9b::(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (dotted) return dotted[1];
  const groups = /^64:ff9b::(?:([0-9a-f]{1,4}):)?([0-9a-f]{1,4})$/.exec(a) ?? /^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4}):/.exec(a);
  if (!groups) return null;
  const n = [parseInt(groups[1] ?? '0', 16), parseInt(groups[2], 16)];
  return n.flatMap((g) => [g >> 8, g & 255]).join('.');
}

/** Whether an IP address (as a name resolves to it) is this computer's or the local network's. */
export function isLocalAddress(ip: string): boolean {
  const a = ip.toLowerCase();
  const v4 = /^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(a)?.slice(1).map(Number);
  // From 224 up are the groups a network's own devices listen on, and broadcast.
  if (v4)
    return (
      v4[0] === 0 ||
      v4[0] === 10 ||
      v4[0] === 127 ||
      v4[0] >= 224 ||
      (v4[0] === 169 && v4[1] === 254) ||
      (v4[0] === 172 && v4[1] >= 16 && v4[1] <= 31) ||
      (v4[0] === 192 && v4[1] === 168) ||
      (v4[0] === 100 && v4[1] >= 64 && v4[1] <= 127)
    );
  const carried = carriedV4(a);
  if (carried) return isLocalAddress(carried);
  return (
    a === '::' ||
    a === '::1' ||
    /^f[cd]/.test(a) ||
    /^fe[89a-f]/.test(a) ||
    /^ff/.test(a) ||
    a.startsWith('::ffff:') ||
    a.startsWith('64:ff9b:1:')
  );
}

/** Whether an IP address (as a name resolves to it) is this computer's own loopback: 127.0.0.0/8 or ::1. */
export function isLoopbackAddress(ip: string): boolean {
  const a = ip.toLowerCase();
  return /^127\.\d+\.\d+\.\d+$/.test(a) || a === '::1';
}

/** A picture's identity: what it is called by whatever address it is read at. */
export const imageKey = (img: SourceImage): string =>
  img.unavailable ? `unavailable:${img.id ?? ''}` : `${img.id !== undefined ? 'id' : 'url'}:${img.id ?? img.url}`;

/** Whether a picture's identity is a fair one for a picture the source names but cannot give (#5661). */
const unavailableId = (id: unknown): id is string => typeof id === 'string' && id.length > 0 && id.length <= 512;

/** A picture reference for a picture the source names but gives no file for (#5661), known by `id`. */
export const unavailableImage = (id: string): SourceImageRef => ({ $image: { url: '', id, unavailable: true } });

/**
 * A way a web address is signed for a while in its query (#5364): S3's (Notion's files), CloudFront's, Google Cloud
 * Storage's and Cloud CDN's, and Azure's. Each is known only by the parameters that together say a signature (`marks`
 * all, and one of `anyOf` when given, with the value of `long` when given at least SIGNATURE_LENGTH long), never by one
 * alone, so a picture service's own `signature`, `sig` or `expires` is left as it is. Once known, all its `params` go.
 */
interface SigningFamily {
  marks: readonly string[];
  anyOf?: readonly string[];
  long?: string;
  /** The hosts it signs on, with their subdomains, when its names are too plain to know it anywhere. */
  hosts?: readonly string[];
  params: readonly string[];
}

/** The shortest signature a family that names it plainly (`sig`, `signature`) is taken to give. */
const SIGNATURE_LENGTH = 20;

const SIGNING: readonly SigningFamily[] = [
  {
    marks: ['x-amz-signature', 'x-amz-credential'],
    params: [
      'x-amz-algorithm',
      'x-amz-content-sha256',
      'x-amz-credential',
      'x-amz-date',
      'x-amz-expires',
      'x-amz-security-token',
      'x-amz-signature',
      'x-amz-signedheaders',
      'x-amz-user-agent'
    ]
  },
  {
    marks: ['awsaccesskeyid', 'signature', 'expires'],
    params: ['awsaccesskeyid', 'signature', 'expires', 'x-amz-security-token']
  },
  { marks: ['key-pair-id', 'signature'], params: ['key-pair-id', 'signature', 'expires', 'policy'] },
  {
    marks: ['x-goog-signature', 'x-goog-credential'],
    params: ['x-goog-algorithm', 'x-goog-credential', 'x-goog-date', 'x-goog-expires', 'x-goog-signature', 'x-goog-signedheaders']
  },
  { marks: ['googleaccessid', 'signature', 'expires'], params: ['googleaccessid', 'signature', 'expires'] },
  { marks: ['keyname', 'signature', 'expires'], long: 'signature', params: ['keyname', 'signature', 'expires'] },
  {
    marks: ['sig', 'sv'],
    anyOf: ['se', 'si'],
    long: 'sig',
    params: ['sv', 'ss', 'srt', 'sp', 'se', 'st', 'spr', 'sig', 'sr', 'si', 'sdd', 'ses', 'skoid', 'sktid', 'skt', 'ske', 'sks', 'skv']
  },
  // Cloudflare Images' private pictures.
  { marks: ['exp', 'sig'], hosts: ['imagedelivery.net'], params: ['exp', 'sig'] }
];

/** The host an address names, in lower case, or '' when it names none it can be read by. */
function hostOf(base: string): string {
  try {
    return new URL(base.startsWith('//') ? `https:${base}` : base).hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return '';
  }
}

/** A query parameter's name as SIGNING lists it: decoded, in lower case. */
function paramName(part: string): string {
  const name = part.split('=')[0].replace(/\+/g, ' ');
  try {
    return decodeURIComponent(name).toLowerCase();
  } catch {
    return name.toLowerCase();
  }
}

/** A query parameter's value, decoded. */
function paramValue(part: string): string {
  const v = part.includes('=') ? part.slice(part.indexOf('=') + 1).replace(/\+/g, ' ') : '';
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

/**
 * An address's query, read: its parts as written, the separator written before each (`&`, or `&amp;` and the like in
 * HTML; none before the first), and the signing families whose parameters it carries (SIGNING). Null for an address
 * with no query.
 */
function signedQuery(url: string): { base: string; parts: string[]; seps: string[]; families: SigningFamily[]; rest: string } | null {
  // A `#` that begins a character reference (`&#38;`) is no fragment.
  const hashAt = url.search(/(?<!&)#/);
  const head = hashAt < 0 ? url : url.slice(0, hashAt);
  const q = head.indexOf('?');
  if (q < 0) return null;
  // Each separator is written back as it was written, so what is given back is never longer than what was read.
  const pieces = head.slice(q + 1).split(/(&(?:amp|#0*38|#x0*26);|&)/i);
  const parts: string[] = [];
  const seps: string[] = [];
  for (let i = 0; i < pieces.length; i += 2) {
    parts.push(pieces[i]);
    seps.push(i ? pieces[i - 1] : '');
  }
  const values = new Map<string, string>();
  for (const p of parts) if (!values.has(paramName(p))) values.set(paramName(p), paramValue(p));
  const families = SIGNING.filter(
    (f) =>
      f.marks.every((m) => values.has(m)) &&
      (!f.anyOf || f.anyOf.some((m) => values.has(m))) &&
      (!f.long || (values.get(f.long) ?? '').length >= SIGNATURE_LENGTH) &&
      (!f.hosts || f.hosts.some((h) => hostOf(head.slice(0, q)) === h || hostOf(head.slice(0, q)).endsWith(`.${h}`)))
  );
  return { base: head.slice(0, q), parts, seps, families, rest: hashAt < 0 ? '' : url.slice(hashAt) };
}

/**
 * Whether a web address is one Airtable signs in its path (#5364), a new one on every read: nothing in the address
 * names the file, and the whole of it lets whoever holds it read the file until it expires, a couple of hours on.
 */
export function pathSigned(url: string): boolean {
  const host = hostOf(url);
  return host === 'airtableusercontent.com' || host.endsWith('.airtableusercontent.com');
}

/**
 * What a Test, the assistant and an entry's text are given in place of an address Airtable signs in its path (#5365):
 * the same on every read, and none that reads the file. Only a picture's own reference keeps the address, to fetch it.
 */
export const PATH_SIGNED_STAND_IN = 'https://airtableusercontent.com/';

/** Half a UTF-16 pair with no other half, which encodeURIComponent refuses: written back as the replacement character. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** How many addresses deep, each given whole as a parameter of the one around it, unsignedUrl reads. */
const NESTED_DEPTH = 8;

/** A parameter kept in an address, an address given whole as its value without that address's own signature. */
function keptPart(p: string, depth: number, changed: () => void): string {
  // An address given whole as a parameter (a picture service's `?url=`) loses its own signature too.
  const value = paramValue(p);
  if (!/^(?:https?:)?\/\//i.test(value)) return p;
  // No picture service chain wraps an address deeper than NESTED_DEPTH. One that does is not read, so it is never
  // kept as given: it becomes its own digest, which names it without anything it carried, and is never longer than it
  // (an ID kept to its length stays within it).
  if (depth >= NESTED_DEPTH) {
    changed();
    return `${p.split('=')[0]}=${createHash('sha256').update(value).digest('hex').slice(0, value.length)}`;
  }
  const inner = unsignedUrl(value, depth + 1);
  if (inner === null) return p;
  changed();
  return `${p.split('=')[0]}=${encodeURIComponent(inner.replace(LONE_SURROGATE, '\uFFFD'))}`;
}

/**
 * A web address without the signature its query carries (SIGNING), or null when it carries none: what stays is the
 * file's own address, the same on every read, with every other parameter as it was written (a size or version the
 * address chooses), in order. An address written into HTML (`&amp;`) is read and given back as written there.
 */
export function unsignedUrl(url: string, depth = 0): string | null {
  const read = signedQuery(url);
  if (!read) return null;
  const drop = new Set(read.families.flatMap((f) => f.params));
  let changed = drop.size > 0;
  const kept: string[] = [];
  for (const [i, p] of read.parts.entries()) {
    if (!p || drop.has(paramName(p))) continue;
    const part = keptPart(p, depth, () => (changed = true));
    kept.push(`${kept.length ? read.seps[i] : ''}${part}`);
  }
  return changed ? `${read.base}${kept.length ? `?${kept.join('')}` : ''}${read.rest}` : null;
}

/** A derived picture ID: a tag and the SHA-256 of what names the picture, so it is one length whatever it is made from. */
export const derivedImageId = (tag: string, parts: readonly unknown[]) =>
  `${tag}:${createHash('sha256').update(JSON.stringify(parts)).digest('hex')}`;

/**
 * The tag of the identity a picture is given whose address is no web address a sync could fetch it from (#5656), such
 * as the relative one Notion's Markdown import writes for a picture it found no file for: a broken picture at the
 * source. A sync never fetches one: it leaves it out and names its record, as it does a picture that will not load.
 */
const UNREADABLE_IMAGE = 'unreadable';

/** The identity of a picture at `address`, which is no web address a sync could fetch it from (UNREADABLE_IMAGE). */
export const unreadableImageId = (address: string) => derivedImageId(UNREADABLE_IMAGE, [address]);

/** Whether a picture is one whose address is no web address a sync could fetch it from (UNREADABLE_IMAGE). */
export const isUnreadableImage = (img: Pick<SourceImage, 'id'>) => img.id?.startsWith(`${UNREADABLE_IMAGE}:`) === true;

/**
 * A picture's ID by its address, when the address is signed in its query (unsignedUrl): the file's own address, the
 * same on every read, while a file put in its place is at another. Undefined for an address that is not signed, which
 * is its own identity.
 */
export function signedImageId(url: string): string | undefined {
  const unsigned = unsignedUrl(url);
  return unsigned === null ? undefined : derivedImageId('url', [unsigned]);
}

/** A web address in text (written whole, or starting `//`), up to what ends one in prose, HTML, Markdown or JSON. */
const URL_IN_TEXT = /(?:https?:)?\/\/[^\s"'<>()[\]{}\\`]+/gi;
/**
 * Text that is one web address and nothing else, or a picture in text's asset (TEXT_IMAGE) with its address: what a
 * file is fetched from, its whole name its own, brackets and all ("garden (1).png"), where text around an address
 * would end it there.
 */
const WHOLE_ADDRESS = /^(\$image:(?:id:[^:]*:)?)?((?:https?:)?\/\/\S+)$/i;

/**
 * Any address on Airtable's attachment host (#5365), as written: to where the address ends (`&` or `#` ending it as
 * another's query value, a comma, a space, a quote or a bracket). Text that names the host is taken to name a file,
 * since Airtable signs its every address in the path and none of them is worth keeping past its expiry.
 */
const PATH_SIGNED_IN_TEXT =
  /(?:https?:)?\/\/(?:[A-Za-z0-9-]+\.)*airtableusercontent\.com(?![A-Za-z0-9-]|\.[A-Za-z0-9]|@)(?::\d+)?[^\s"'<>()[\]{}`,&#|^~*]*/gi;
/** The same address encoded once or twice (`%2F`, `%252F`), as another's query value: to its end, or its `%26` or `%23`. */
const PATH_SIGNED_ENCODED =
  /(?:https?%(?:25)?3A)?%(?:25)?2F%(?:25)?2F(?:[A-Za-z0-9-]+\.)*airtableusercontent\.com(?![A-Za-z0-9-]|\.[A-Za-z0-9]|%(?:25)?40)(?:(?!%(?:25)?2[36])[^\s"'<>()[\]{}`,&#|^~*])*/gi;
/** What ends a sentence after an address is the sentence's: kept after the stand-in. */
const SENTENCE_END = /[.,;:!?]*$/;

/**
 * `text` with each signed web address in it without its signature (unsignedUrl), and what ends a sentence after one
 * left after it. Text that is one address (WHOLE_ADDRESS) loses its signature whole first, then any address inside it.
 * Then each address on Airtable's attachment host, as written or encoded once or twice, is its stand-in
 * (PATH_SIGNED_STAND_IN), unless `paths` is false: a picture's own ID, which the stand-in would make every such
 * picture's.
 */
export function unsignedText(text: string, paths = true): string {
  const unsigned = withoutQuerySignatures(text);
  if (!paths || !/airtableusercontent/i.test(unsigned)) return unsigned;
  return unsigned
    .replace(PATH_SIGNED_IN_TEXT, (m) => `${PATH_SIGNED_STAND_IN}${SENTENCE_END.exec(m)![0]}`)
    .replace(PATH_SIGNED_ENCODED, (m) => {
      const once = encodeURIComponent(PATH_SIGNED_STAND_IN);
      // Encoded twice when its own start is (`%252F`), whatever its file's name holds.
      return `${/^(?:https?%25|%252F)/i.test(m) ? encodeURIComponent(once) : once}${SENTENCE_END.exec(m)![0]}`;
    });
}

function withoutQuerySignatures(text: string): string {
  if (!text.includes('//')) return text;
  const whole = WHOLE_ADDRESS.exec(text);
  const unsigned = whole ? `${whole[1] ?? ''}${unsignedUrl(whole[2]) ?? whole[2]}` : text;
  return unsigned.replace(URL_IN_TEXT, (found) => {
    // The punctuation that ends a sentence after an address is the sentence's, never the address's: read from the end.
    let cut = found.length;
    while (cut > 0 && '.,;:!?'.includes(found[cut - 1])) cut--;
    const u = found.slice(0, cut);
    return `${unsignedUrl(u) ?? u}${found.slice(cut)}`;
  });
}

/** Text with each `%XX` escape read as its byte: a stray `%` elsewhere stops none of them. */
const decoded = (text: string) => text.replace(/%([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));

/**
 * Whether text names Airtable's attachment host, as written or decoded once or twice: what no record's ID may, since
 * Airtable signs each of its addresses anew on every read, and its stand-in in an entry would be every such record's.
 */
export const namesPathSignedHost = (text: string): boolean =>
  [text, decoded(text), decoded(decoded(text))].some((t) => /airtableusercontent/i.test(t));

/**
 * `v` (what a Test or the assistant is shown) with every signed web address in its text and its keys without its
 * signature (unsignedUrl): a signed address lets whoever holds it read the file until it expires, and is no part of
 * what a record says. Everything else is as it was.
 */
export function withoutSignedUrls<T>(v: T): T {
  const walk = (x: unknown): unknown => {
    if (typeof x === 'string') return unsignedText(x);
    if (Array.isArray(x)) return x.map(walk);
    if (x && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype)
      return Object.fromEntries(Object.entries(x).map(([k, y]) => [unsignedText(k), walk(y)]));
    return x;
  };
  return walk(v) as T;
}

/**
 * A record with every signed web address in its text without its signature (#5364): its text fields, links and
 * formatted text, as an entry would keep them. A signed address stops working once it expires, lets whoever reads the
 * entry read the file until then, and changes on every read, so a record that kept one would be written again on every
 * sync. Only the addresses its pictures are fetched from keep theirs: a picture reference's, and a picture in text's.
 */
export function withoutTextSignatures(r: NormalizedRecord): NormalizedRecord {
  return textWithoutSignatures(r) as NormalizedRecord;
}

/** `v`, part of a record, as withoutTextSignatures leaves it: a picture's address kept, and the words said of it not. */
export function textWithoutSignatures(v: unknown): unknown {
  const walk = (x: unknown): unknown => {
    if (typeof x === 'string') return unsignedText(x);
    if (!x || typeof x !== 'object') return x;
    if (Array.isArray(x)) return x.map(walk);
    // A picture's fetch address is its own, even one too long to be one, which is then refused as it was given.
    const image = (x as { $image?: unknown }).$image;
    if (!Array.isArray(x) && Object.keys(x).length === 1 && image && typeof image === 'object' && !Array.isArray(image)) {
      const { url, id, ...said } = image as Record<string, unknown>;
      return { $image: { url, ...(id !== undefined ? { id } : {}), ...(walk(said) as object) } };
    }
    const o = x as Record<string, unknown>;
    const inText = o.type === 'image' && typeof o.assetId === 'string' && o.assetId.startsWith(TEXT_IMAGE);
    return Object.fromEntries(Object.entries(o).map(([k, y]) => [k, inText && k === 'assetId' ? y : walk(y)]));
  };
  return walk(v);
}

/** Whether a value is a picture reference. */
export function isImageRef(v: unknown): v is SourceImageRef {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length !== 1) return false;
  const img = (v as { $image?: unknown }).$image as Partial<SourceImage> | undefined;
  // One the source names but gives no file for (#5661): no address, and only who it is.
  if (img && typeof img === 'object' && img.unavailable !== undefined)
    return img.unavailable === true && img.url === '' && unavailableId(img.id) && img.name === undefined && img.alt === undefined;
  return (
    !!img &&
    typeof img === 'object' &&
    typeof img.url === 'string' &&
    /^https?:\/\//i.test(img.url) &&
    img.url.length <= 4096 &&
    (img.id === undefined || (typeof img.id === 'string' && img.id.length > 0 && img.id.length <= 512)) &&
    (img.name === undefined || typeof img.name === 'string') &&
    (img.alt === undefined || typeof img.alt === 'string')
  );
}

/**
 * How a picture in a record's text is written until a sync brings it into the library: an image block whose asset is
 * `$image:` and the picture's web address. A picture whose address changes on every read (a Notion page's, #5369) is
 * written `$image:id:`, who it is (escaped as a part of an address is, so it holds no colon), a colon and its address:
 * its identity rides with it to where the sync gives the block its library image in its place, and is never kept.
 */
export const TEXT_IMAGE = '$image:';

/** What follows TEXT_IMAGE in a picture in text that says who it is. */
const NAMED_TEXT_IMAGE = /^id:([^:]*):/;
/** What follows TEXT_IMAGE in a picture in text the source names but cannot give (#5661): who it is, and nothing after. */
const UNAVAILABLE_TEXT_IMAGE = /^unavailable:([^:]*)$/;

/** The asset of an image block showing the picture at `url` in a record's text, said to be `id` when given (TEXT_IMAGE). */
export const textImageAsset = (url: string, id?: string): string =>
  `${TEXT_IMAGE}${id !== undefined ? `id:${encodeURIComponent(id)}:` : ''}${url}`;

/** The asset of an image block showing a picture the source names but gives no file for (#5661), known by `id`. */
export const unavailableTextImage = (id: string): string => `${TEXT_IMAGE}unavailable:${encodeURIComponent(id)}`;

/** The picture an image block's TEXT_IMAGE asset shows: its address, and who it is when it says, else as its address says. */
function textImage(asset: string): Pick<SourceImage, 'url' | 'id' | 'unavailable'> {
  const ref = asset.slice(TEXT_IMAGE.length);
  const gone = UNAVAILABLE_TEXT_IMAGE.exec(ref);
  if (gone) {
    let id = '';
    try {
      id = decodeURIComponent(gone[1]);
    } catch {
      // An identity that cannot be read is none.
    }
    // One that says who it is in a way no picture is gives no address, and is refused where every picture's address is.
    return unavailableId(id) ? { url: '', id, unavailable: true } : { url: ref };
  }
  const named = NAMED_TEXT_IMAGE.exec(ref);
  if (named) {
    let id = '';
    try {
      id = decodeURIComponent(named[1]);
    } catch {
      // An identity that cannot be read is none.
    }
    // One that says who it is in a way no picture is (nothing, or too long) gives no address either, so it is refused
    // where every picture's address is, never fetched as some other picture.
    return id && id.length <= 512 ? { url: ref.slice(named[0].length), id } : { url: ref };
  }
  const id = signedImageId(ref);
  return { url: ref, ...(id ? { id } : {}) };
}

/** The pictures in text a record holds, by their image blocks. */
export function textImages(blocks: unknown): SourceImage[] {
  if (!Array.isArray(blocks)) return [];
  const out: SourceImage[] = [];
  for (const b of blocks as Array<{ type?: unknown; assetId?: unknown; alt?: unknown }>) {
    if (!b || b.type !== 'image' || typeof b.assetId !== 'string' || !b.assetId.startsWith(TEXT_IMAGE)) continue;
    // Whatever address it gives: one that is no picture on the web is refused where every picture's address is.
    const img = textImage(b.assetId);
    out.push({ ...img, ...(typeof b.alt === 'string' && b.alt && !img.unavailable ? { alt: b.alt } : {}) });
  }
  return out;
}

/** The pictures the picture cells of a list field's rows show: each row's cells that are picture references. */
export function rowImages(rows: unknown): SourceImage[] {
  if (!Array.isArray(rows)) return [];
  const out: SourceImage[] = [];
  for (const row of rows)
    if (row && typeof row === 'object' && !Array.isArray(row)) for (const v of Object.values(row)) if (isImageRef(v)) out.push(v.$image);
  return out;
}

/** Whether `field` of the collection, by `fields`, is a list: its value is rows, never blocks of text, whatever its cells are called. */
const isListField = (fields: FieldKinds, field: string) => Object.hasOwn(fields, field) && kindOf(fields[field]) === 'list';

/**
 * The pictures a record shows: its featured image, its image fields', its list fields' rows' (`fields` says which are
 * lists), and those in its text and rich text fields.
 */
export function recordImages(r: NormalizedRecord, fields: FieldKinds = {}): SourceImage[] {
  const out: SourceImage[] = [];
  if (isImageRef(r.featuredImage)) out.push(r.featuredImage.$image);
  for (const [k, v] of Object.entries(r.values ?? {})) {
    if (isImageRef(v)) out.push(v.$image);
    else out.push(...(isListField(fields, k) ? rowImages(v) : textImages(v)));
  }
  out.push(...textImages(r.body));
  return out;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const text = (v: unknown, max: number) => v === undefined || (typeof v === 'string' && v.length <= max);

/** What is wrong with a record as a kind of source read it, into a collection of `fields`, or null. Never quotes what it holds. */
export function recordProblem(r: unknown, fields: FieldKinds = {}): string | null {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return 'a record is not an object';
  const o = r as Record<string, unknown>;
  if (typeof o.externalId !== 'string' || !o.externalId.trim() || o.externalId.length > 512) return 'a record has no ID';
  if (typeof o.title !== 'string' || !o.title.trim() || o.title.length > 200) return 'a record has no title, or one too long';
  if (!text(o.slug, 400) || !text(o.excerpt, 320)) return 'a record has a detail too long';
  if (o.authors !== undefined) {
    const byline = bylineProblem(o.authors);
    if (byline) return byline;
  }
  for (const k of ['publishedAt', 'updatedAt'] as const)
    if (o[k] !== undefined && (typeof o[k] !== 'string' || !DAY.test(o[k] as string))) return 'a record has a date not written YYYY-MM-DD';
  if (o.draft !== undefined && typeof o.draft !== 'boolean') return 'a record says it is published in a way that is not true or false';
  if (o.featuredImage !== undefined && !isImageRef(o.featuredImage)) return 'a record has a featured image that is not a web address';
  if (
    o.terms !== undefined &&
    (!o.terms ||
      typeof o.terms !== 'object' ||
      Array.isArray(o.terms) ||
      !Object.values(o.terms).every((t) => Array.isArray(t) && t.every((x) => typeof x === 'string')))
  )
    return 'a record has terms that are not lists of term IDs';
  if (o.seo !== undefined) {
    const seo = seoProblem(o.seo);
    if (seo) return seo;
  }
  if (o.values !== undefined && (!o.values || typeof o.values !== 'object' || Array.isArray(o.values)))
    return 'a record has field values that are damaged';
  if (o.body !== undefined && !Array.isArray(o.body)) return 'a record has text that is damaged';
  if (o.address !== undefined && !isArticleAddress(o.address)) return 'a record’s address is not a whole web address';
  // A picture in a record's text is one the source has, at its address: never the project's own library image.
  const ownPicture = (blocks: unknown) =>
    Array.isArray(blocks) &&
    blocks.some(
      (b) =>
        !!b &&
        typeof b === 'object' &&
        (b as { type?: unknown }).type === 'image' &&
        !String((b as { assetId?: unknown }).assetId ?? '').startsWith(TEXT_IMAGE)
    );
  // A list's rows are no blocks of text, whatever their cells are called.
  if (
    ownPicture(o.body) ||
    (o.values && typeof o.values === 'object' && Object.entries(o.values).some(([k, v]) => !isListField(fields, k) && ownPicture(v)))
  )
    return 'a record’s text shows a picture by a library ID: give its web address with helpers.image or $image:';
  for (const k of Object.keys(o)) if (!RECORD_KEYS.has(k)) return 'a record has a detail no entry has';
  return null;
}

/**
 * What is wrong with a record's byline (#6184), or null: a list of one to MAX_ENTRY_AUTHORS names, each one line within
 * a credit's limit, none twice. No one is credited by leaving it out. Never quotes what it holds.
 */
function bylineProblem(authors: unknown): string | null {
  if (!Array.isArray(authors) || !authors.length) return 'a record’s authors are not a list of names: leave them out for none';
  if (authors.length > MAX_ENTRY_AUTHORS) return `a record credits more than ${MAX_ENTRY_AUTHORS} authors`;
  const seen = new Set<string>();
  for (const a of authors as unknown[]) {
    if (typeof a !== 'string' || creditTextProblem(a)) return 'a record has an author whose name is not one line of text, or is too long';
    // Compared as its entry is credited: each run of spaces one.
    const key = creditKey(a.replace(/\s+/g, ' '));
    if (seen.has(key)) return 'a record credits one author twice';
    seen.add(key);
  }
  return null;
}

const RECORD_KEYS = new Set([
  'externalId',
  'title',
  'slug',
  'publishedAt',
  'updatedAt',
  'draft',
  'authors',
  'address',
  'excerpt',
  'featuredImage',
  'terms',
  'seo',
  'values',
  'body'
]);

/** What is wrong with a record's search settings, or null. Never quotes what they hold. */
function seoProblem(seo: unknown): string | null {
  if (!seo || typeof seo !== 'object' || Array.isArray(seo)) return 'a record has search settings that are damaged';
  const o = seo as Record<string, unknown>;
  for (const k of Object.keys(o))
    if (!['title', 'description', 'canonical', 'noindex', 'nofollow'].includes(k)) return 'a record has a search setting no entry has';
  if (!text(o.title, TEXT_LIMITS.seoTitle) || !text(o.description, TEXT_LIMITS.pageDescription))
    return 'a record has a search title or description too long';
  if (o.canonical !== undefined && (typeof o.canonical !== 'string' || !checkCanonicalUrl(o.canonical).ok))
    return 'a record has a canonical address that is not a whole web address';
  if (o.noindex !== undefined && typeof o.noindex !== 'boolean')
    return 'a record says whether search engines may list it in a way that is not true or false';
  if (o.nofollow !== undefined && typeof o.nofollow !== 'boolean')
    return 'a record says whether search engines may follow its links in a way that is not true or false';
  return null;
}
