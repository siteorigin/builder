/**
 * What each WordPress import committed into the project left as evidence of the move (#5770): the old site's addresses
 * it found and how each was kept (at the same address, by a redirect, or not at all, with why), and for each post and
 * page it brought, which SEO plugin gave each search setting it brought and its value, the shortcodes it removed and the pictures and
 * files that could not come. Kept in a document of its own (siteorigin/wordpress-migration.json), absent for a project
 * no WordPress import went into, one batch per import, appended by the import's own transaction (so undoing the import
 * takes its batch away): a later import of the same site adds its own beside the earlier ones, and nothing rewrites one
 * but the author marking what an item lost as put right (`resolved`, #5797). It records what the import did, so a post
 * moved or removed later leaves its row as it was; what still holds is worked out against the project as it is. It is
 * the project's, never the website's: no website, publication or live session's guest is handed it.
 */
import { z } from 'zod';
import type { ProjectState } from './types';
import { SCHEMA_VERSION } from './types';
import { isWordpressSiteKey } from './authors';
import { findEntry, isArchiveGrouping } from './collections';
import { newId } from './ids';
import { CANONICAL_URL_MAX } from './seo';

/** Where the inventory is kept, relative to the project folder. */
export const WORDPRESS_MIGRATION_FILE = 'siteorigin/wordpress-migration.json';

/**
 * The operations that change it: an import records its batch; the author dismisses, restores or clears it, and marks
 * what an item lost as resolved or not.
 */
export const WORDPRESS_MIGRATION_OPERATIONS = [
  'wordpressMigration.record',
  'wordpressMigration.manage',
  'wordpressMigration.resolve'
] as const;
export const isWordpressMigrationOp = (op: { type: string }): boolean =>
  (WORDPRESS_MIGRATION_OPERATIONS as readonly string[]).includes(op.type);

/** The SEO plugins whose settings an import reads (posts-import/wordpress-seo.ts), as the inventory names them. */
export const WORDPRESS_SEO_PLUGINS = ['yoast', 'rank-math', 'seopress', 'aioseo', 'seo-framework'] as const;
export type WordpressSeoPlugin = (typeof WORDPRESS_SEO_PLUGINS)[number];

/** The search settings an inventory says the source of, each by the plugin it came from. */
export const WORDPRESS_SEO_FIELDS = ['title', 'description', 'socialTitle', 'socialDescription', 'canonical', 'socialImage'] as const;
export type WordpressSeoField = (typeof WORDPRESS_SEO_FIELDS)[number];
export type WordpressSeoSources = Partial<Record<WordpressSeoField, WordpressSeoPlugin>>;

/**
 * A search setting as an import wrote it (#5796): the plugin it came from, and the value the project was given (a sharing
 * image's is its library ID), so one the author has rewritten since is told from one that is still WordPress's.
 */
export interface WordpressSeoEvidence {
  plugin: WordpressSeoPlugin;
  value: string;
}

/** The most posts and pages one batch names: what a review brings, its new and updated items counted apart, and more. */
export const MAX_MIGRATION_ITEMS = 2400;
/** The most old addresses one batch names. */
export const MAX_MIGRATION_URLS = 50000;
/** The most shortcodes named for one item: the 20 its text's reader keeps, with its widgets' and an earlier import's. */
export const MAX_MIGRATION_SHORTCODES = 60;
/** The most pictures and files named as missing for one item. */
export const MAX_MIGRATION_MISSING = 2000;
/** The longest reason an address row gives for not being kept. */
export const MAX_MIGRATION_REASON = 500;
/** The longest title an address row keeps of the item it was found for. */
export const MAX_MIGRATION_TITLE = 500;

/** What an imported post or page became: an entry of a collection, or a page of the site. */
export type MigrationItemTarget = { kind: 'entry'; collectionId: string; entryId: string } | { kind: 'page'; pageId: string };

/**
 * Why a picture or file of an item did not come: not in the export's folder (`not-found`), its download from the old
 * site failed (`download-failed`), the library refused it as the import added it (`refused`), or the source names none
 * the import could find (`missing`, a reference with nothing to look for).
 */
export type MigrationMediaReason = 'not-found' | 'download-failed' | 'refused' | 'missing';

/**
 * What an import could not bring of an item, each left to the author to put right and marked resolved apart (#5797): its
 * shortcodes, or its pictures and files.
 */
export const MIGRATION_CLEANUPS = ['shortcodes', 'missing'] as const;
export type MigrationCleanup = (typeof MIGRATION_CLEANUPS)[number];

/** A post or page an import brought, and the evidence of how it came. */
export interface WordpressMigrationItem {
  /** The source's key for it (`wp:42`), unique in its batch. */
  key: string;
  target: MigrationItemTarget;
  /**
   * Each search setting the import gave it, with the plugin it came from and what it was: {} when it brought none. A
   * canonical address that named the old page's own is none: the page gives its own new address.
   */
  seo: Partial<Record<WordpressSeoField, WordpressSeoEvidence>>;
  /** The shortcodes removed from its text, by name. */
  shortcodes?: string[];
  /** The pictures and files it shows or links to that did not come, each as the source named it. */
  missing?: Array<{ ref: string; reason: MigrationMediaReason; file?: true }>;
  /** Which of those two the author has put right, or let go of. */
  resolved?: MigrationCleanup[];
  /**
   * Its old address is not known (#6154): a custom type's whose base the site gave no evidence of and the author did not
   * confirm, so the inventory names no address for it, and none can be said to work.
   */
  unverifiedAddress?: true;
}

/**
 * The kinds of the old site's addresses an inventory names: a `term` is the archive of a term of one of the site's own
 * taxonomies (#6153), neither a category nor a tag, and a `redirection` one its Redirection plugin sent on (#6157).
 */
export const MIGRATION_URL_KINDS = ['post', 'page', 'category', 'tag', 'term', 'author', 'feed', 'redirection'] as const;
export type MigrationUrlKind = (typeof MIGRATION_URL_KINDS)[number];

/**
 * How an old address was kept: it is the address of what it became (`matched`), a redirect the import made sends it on
 * (`redirect`), one the project had already did (`existing`), or nothing does (`unmapped`, with why when known).
 */
export type MigrationUrlStatus = 'matched' | 'redirect' | 'existing' | 'unmapped';

/** Where an old address leads on this website: an item, a collection's archive or index, or the website's feed. */
export type MigrationUrlTarget =
  | MigrationItemTarget
  | { kind: 'collection'; collectionId: string; taxonomy?: string; termId?: string; authorId?: string }
  | { kind: 'feed' };

/** One of the old site's addresses an import found. */
export interface WordpressMigrationUrl {
  kind: MigrationUrlKind;
  /** The address, as the old site spelled it from its host's root (`/blog/2019/05/hello/`). */
  from: string;
  status: MigrationUrlStatus;
  /** What it leads to, when known: also for one that can't be kept, where it would have gone. */
  target?: MigrationUrlTarget;
  /** The website's route it is at or is sent to, as the import made it. */
  to?: string;
  /** Kept, but only once what it leads to is there: a published post, an archive with a post in it. */
  pending?: true;
  /** Why it can't be kept, in the review's words. */
  reason?: string;
  /**
   * The title of the post or page it was found for, as the import brought it: what names that item once the project no
   * longer has it (#6100).
   */
  title?: string;
  /**
   * Another item of the import had this very address too (#5795), so the one named by `target` is only the first found:
   * which of them visitors want is the author's to say.
   */
  contested?: true;
}

/** One import's evidence. */
export interface WordpressMigrationBatch {
  /** `wm_` and lowercase letters and numbers, unique in the document. */
  id: string;
  /** When the import committed, as an ISO time. */
  importedAt: string;
  /** The old site's key (wordpressSiteKey), when its source names one. */
  site?: string;
  items: WordpressMigrationItem[];
  urls: WordpressMigrationUrl[];
}

/** The inventory as stored in siteorigin/wordpress-migration.json. */
export interface WordpressMigrationDoc {
  schemaVersion: number;
  /** Oldest first; never empty. */
  batches: WordpressMigrationBatch[];
  /** The author put the scorecard away: kept until a later import brings a batch, or the author restores it. */
  dismissed?: true;
}

/** A new batch's ID. */
export const newMigrationBatchId = (): string => newId('wm');

const ID = z.string().min(1).max(200);
/** The longest value kept is a canonical address's. */
const SEO_EVIDENCE = z.object({ plugin: z.enum(WORDPRESS_SEO_PLUGINS), value: z.string().min(1).max(CANONICAL_URL_MAX) }).strict();
const ITEM_TARGET = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('entry'), collectionId: ID, entryId: ID }).strict(),
  z.object({ kind: z.literal('page'), pageId: ID }).strict()
]);
const URL_TARGET = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('entry'), collectionId: ID, entryId: ID }).strict(),
  z.object({ kind: z.literal('page'), pageId: ID }).strict(),
  z
    .object({
      kind: z.literal('collection'),
      collectionId: ID,
      // A grouping whose terms have archives: categories, tags, or one of the collection's own (#6153).
      taxonomy: z.string().refine(isArchiveGrouping, 'A term’s archive names a grouping whose terms have archives.').optional(),
      termId: ID.optional(),
      authorId: ID.optional()
    })
    .strict()
    .refine((t) => !(t.authorId && (t.taxonomy || t.termId)), 'An archive is a term’s or an author’s, not both.')
    .refine((t) => !t.taxonomy === !t.termId, 'A term’s archive names its grouping and its term.'),
  z.object({ kind: z.literal('feed') }).strict()
]);

/** One item of a batch: each one a batch is made of is checked alone first (main/posts-import/wordpress-migration). */
export const WORDPRESS_MIGRATION_ITEM = z
  .object({
    key: z.string().min(1).max(200),
    target: ITEM_TARGET,
    seo: z
      .object({
        title: SEO_EVIDENCE.optional(),
        description: SEO_EVIDENCE.optional(),
        socialTitle: SEO_EVIDENCE.optional(),
        socialDescription: SEO_EVIDENCE.optional(),
        canonical: SEO_EVIDENCE.optional(),
        socialImage: SEO_EVIDENCE.optional()
      })
      .strict(),
    shortcodes: z.array(z.string().min(1).max(80)).min(1).max(MAX_MIGRATION_SHORTCODES).optional(),
    missing: z
      .array(
        z
          .object({
            ref: z.string().min(1).max(1000),
            reason: z.enum(['not-found', 'download-failed', 'refused', 'missing']),
            file: z.literal(true).optional()
          })
          .strict()
      )
      .min(1)
      .max(MAX_MIGRATION_MISSING)
      .optional(),
    resolved: z.array(z.enum(MIGRATION_CLEANUPS)).min(1).max(MIGRATION_CLEANUPS.length).optional(),
    unverifiedAddress: z.literal(true).optional()
  })
  .strict()
  .refine((i) => new Set(i.resolved).size === (i.resolved?.length ?? 0), 'What is resolved is named once.')
  .refine((i) => !i.resolved?.some((what) => !i[what]), 'Only what an import could not bring is resolved.');

/** One address of a batch. */
export const WORDPRESS_MIGRATION_URL = z
  .object({
    kind: z.enum(MIGRATION_URL_KINDS),
    from: z.string().min(1).max(4096),
    status: z.enum(['matched', 'redirect', 'existing', 'unmapped']),
    target: URL_TARGET.optional(),
    to: z.string().min(1).max(4096).optional(),
    pending: z.literal(true).optional(),
    reason: z.string().min(1).max(MAX_MIGRATION_REASON).optional(),
    title: z.string().min(1).max(MAX_MIGRATION_TITLE).optional(),
    contested: z.literal(true).optional()
  })
  .strict()
  .refine((u) => u.status !== 'unmapped' || !u.pending, 'An address that is not kept waits for nothing.')
  .refine((u) => u.status === 'unmapped' || !!u.to, 'A kept address names the route it leads to.');

/** One import's batch, as an operation carries it and the document stores it. */
export const WORDPRESS_MIGRATION_BATCH = z
  .object({
    id: z.string().regex(/^wm_[a-z0-9]{4,32}$/, 'A batch ID is wm_ followed by lowercase letters and numbers.'),
    importedAt: z.iso.datetime({ offset: true }),
    site: z
      .string()
      .min(1)
      .max(400)
      .refine(isWordpressSiteKey, 'The site is its http(s) address and installation path, with no user name, query or fragment.')
      .optional(),
    items: z.array(WORDPRESS_MIGRATION_ITEM).max(MAX_MIGRATION_ITEMS),
    urls: z.array(WORDPRESS_MIGRATION_URL).max(MAX_MIGRATION_URLS)
  })
  .strict()
  .superRefine((b, ctx) => {
    const keys = new Set<string>();
    for (const [i, item] of b.items.entries()) {
      if (keys.has(item.key)) ctx.addIssue({ code: 'custom', path: ['items', i, 'key'], message: `names the item ${item.key} twice` });
      keys.add(item.key);
    }
    if (!b.items.length && !b.urls.length) ctx.addIssue({ code: 'custom', message: 'A batch names an item or an address.' });
  });

const STORED = z
  .object({
    schemaVersion: z.number().int().positive(),
    batches: z.array(WORDPRESS_MIGRATION_BATCH).min(1),
    dismissed: z.literal(true).optional()
  })
  .strict();

/**
 * Why a stored inventory cannot be read, or null when it can: every batch well formed, at least one, each ID once. The
 * posts and pages its rows name may have gone since, which is the scorecard's to say, never the file's.
 */
export function wordpressMigrationDocProblem(doc: unknown): string | null {
  const parsed = STORED.safeParse(doc);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const at = issue.path.length ? `${issue.path.join('.')}: ` : '';
    return `is not a WordPress migration record (${at}${issue.message})`;
  }
  const ids = new Set<string>();
  for (const b of parsed.data.batches) {
    if (ids.has(b.id)) return `has the import ${b.id} twice`;
    ids.add(b.id);
  }
  return null;
}

/** The project's inventory with `batch` appended, and the scorecard shown again: a new import is news. */
export function withMigrationBatch(state: ProjectState, batch: WordpressMigrationBatch): void {
  const was = state.wordpressMigration;
  state.wordpressMigration = { schemaVersion: was?.schemaVersion ?? SCHEMA_VERSION, batches: [...(was?.batches ?? []), batch] };
}

/**
 * Each post and page the inventory names, as the latest import to bring it left it: an update puts the source's text
 * over the one here, so what an earlier import of the same item could not bring is the later one's to say (an import
 * carries on what it leaves as it was: main/posts-import/wordpress-migration). The same item is the same key of the
 * same site: two sites' front pages can both have gone into Home. An entry is only ever the one item, whose key can be its
 * place in an export that gives its posts no IDs. In the order the imports first brought them.
 */
export function latestMigrationItems(
  doc: WordpressMigrationDoc | undefined
): Map<string, { batchId: string; item: WordpressMigrationItem }> {
  const latest = new Map<string, { batchId: string; item: WordpressMigrationItem }>();
  for (const batch of doc?.batches ?? [])
    for (const item of batch.items) latest.set(migrationItemId(batch.site, item), { batchId: batch.id, item });
  return latest;
}

/** What tells one imported item from another across imports (latestMigrationItems). */
export const migrationItemId = (site: string | undefined, { key, target }: Pick<WordpressMigrationItem, 'key' | 'target'>): string =>
  JSON.stringify(target.kind === 'page' ? [site ?? '', key, target.pageId] : [target.entryId]);

/** One thing to put right of an imported post or page: its shortcodes, or its pictures and files (#5797). */
export interface MigrationCleanupRow {
  /** The batch and item it is of, as `wordpressMigration.resolve` names them. */
  batchId: string;
  key: string;
  what: MigrationCleanup;
  /** The page or entry as the project has it now, in the collection it is in now. */
  target: MigrationItemTarget;
  title: string;
  shortcodes: string[];
  missing: NonNullable<WordpressMigrationItem['missing']>;
  resolved: boolean;
}

/**
 * What the WordPress imports could not bring and the author is to put right, for each post and page still in the
 * project: empty for an import that brought everything, and for a project with none.
 */
export function migrationCleanup(state: Pick<ProjectState, 'wordpressMigration' | 'pages' | 'collections'>): MigrationCleanupRow[] {
  const rows: MigrationCleanupRow[] = [];
  for (const { batchId, item } of latestMigrationItems(state.wordpressMigration).values()) {
    if (!item.shortcodes && !item.missing) continue;
    const at = targetNow(state, item.target);
    if (!at) continue;
    for (const what of MIGRATION_CLEANUPS)
      if (item[what])
        rows.push({
          batchId,
          key: item.key,
          what,
          ...at,
          shortcodes: what === 'shortcodes' ? item.shortcodes! : [],
          missing: what === 'missing' ? item.missing! : [],
          resolved: !!item.resolved?.includes(what)
        });
  }
  return rows;
}

function targetNow(
  state: Pick<ProjectState, 'pages' | 'collections'>,
  target: MigrationItemTarget
): Pick<MigrationCleanupRow, 'target' | 'title'> | null {
  if (target.kind === 'page') return Object.hasOwn(state.pages, target.pageId) ? { target, title: state.pages[target.pageId].title } : null;
  const found = findEntry(state, target.entryId);
  return found ? { target: { ...target, collectionId: found.collection.settings.id }, title: found.entry.title } : null;
}
