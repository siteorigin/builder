import { dirname } from 'node:path';
import { promises as fs } from 'node:fs';
import { z } from 'zod';
import type { PublishedSince, PublishStatus } from '@shared/api';
import type { HostingPreview, HostingProviderId } from '@shared/hosting';
import { VERSION_NAME_MAX } from '@shared/version-review';
import { changedParts, unexportedChanges, type WebsitePrint } from './later-edits';
import { readRegularFile } from './packs/files';
import { atomicWrite, toJson } from './project/fsutil';

/**
 * What the project's bound targets were last published with (#2649), kept in its local state
 * (`.siteorigin/publish-history.json`): what the website was built from, so the editor can say whether the live site
 * is up to date. One record for each target the host keeps for the project (its static site's and its full site's,
 * #2530) and one for its Git repository, each only for the binding it went through, in the folder it went from.
 */
export const PUBLISH_HISTORY_FILE = 'publish-history.json';

/** The most the file is read at: far past two prints of a website of thousands of pages. */
const MAX_FILE_BYTES = 16 * 1024 * 1024;

export type PublishBy = 'host' | 'git';
/** Where a record is kept: the host's static site's target (`host`), its full site's (`hostFull`), or the Git repository. */
export type PublishSlot = PublishBy | 'hostFull';
const SLOTS: readonly PublishSlot[] = ['host', 'hostFull', 'git'];
/** The record slot of a publish through `by`, the way `mode` says: the host keeps a target for each way (#2530). */
export const publishSlot = (by: PublishBy, mode: 'static' | 'full'): PublishSlot => (by === 'host' && mode === 'full' ? 'hostFull' : by);

export interface PublishRecord {
  bindingId: string;
  /** The project's folder as it was published from: a copy of the folder has published nothing. */
  dir: string;
  publishedAt: string;
  /** The address the host serves it at, or the Git repository's. */
  url: string;
  /** What names this delivery: the host's own deployment ID, or the publication's commit. */
  delivery: string;
  /** What the website was built from (websitePrint). */
  print: WebsitePrint;
  /** The website's files written by hand (ProjectSession.authoredDigest), or null when they could not be read. */
  authored: string | null;
  /**
   * A later publish began sending and was not heard to finish or to fail, so the target may or may not hold what this
   * records: set before anything is sent, so a project closed or an app stopped meanwhile still says so.
   */
  unconfirmed?: true;
  /** Its version is not in Saved versions yet: sending the same delivery again lists it. */
  unlisted?: true;
  /** The ID of the saved version listed for this delivery (#4216), once it is listed. */
  version?: string;
  /**
   * The change History stood at as what was sent was taken (#5310): its newest applied change, or null when none was
   * applied. Absent when it wasn't known.
   */
  history?: { id: string; revision: number } | null;
}

export type PublishRecords = Partial<Record<PublishSlot, PublishRecord>> & {
  /** Each named destination's (#4559), by its ID: its own record, which `bindingId` names it by. */
  destinations?: Record<string, PublishRecord>;
  /** The preview the static site's target keeps (#6977): what it was built from, `delivery` its deployment. */
  preview?: PublishRecord;
};

/** A named destination as its status is worked out (#4559): what it is, and what it says of its last publish. */
export interface DestinationTarget {
  id: string;
  name: string;
  /** The host as the editor names it. */
  label: string;
  /** The address it is served at once published, else the name of the target it publishes to. */
  siteName: string;
  url: string | null;
  last: { delivery: string; at: string } | null;
}

/** The project's targets as the app has them bound, and what each binding itself says of its last publish. */
export interface PublishTargets {
  /**
   * `checkFailed`: the check at the host after its last publish there didn't pass (smoke.ts): live, not as it should be.
   * `preview`: the preview the target keeps (#3882): its address and when the host made it, to share (#6991), and its
   * deployment with the day and the moment it was built for, to say what changed since (#6977).
   */
  host:
    | (BoundTarget & {
        provider: HostingProviderId;
        label: string;
        siteName: string;
        url: string | null;
        checkFailed?: string;
        preview?: Pick<HostingPreview, 'url' | 'createdAt' | 'deployId' | 'day' | 'at'>;
      })
    | null;
  git: (BoundTarget & { url: string; branch: string }) | null;
}

interface BoundTarget {
  bindingId: string;
  /** The last delivery the binding records, and when: null before its first. */
  last: { delivery: string; at: string } | null;
}

const PART = z
  .object({
    h: z.string().max(64),
    n: z.string().max(2000).optional(),
    c: z.string().max(200).optional(),
    f: z.literal(true).optional(),
    held: z.literal(true).optional()
  })
  .strict();
const RECORD = z
  .object({
    bindingId: z.string().min(1).max(200),
    dir: z.string().min(1).max(4096),
    publishedAt: z
      .string()
      .max(40)
      .refine((v) => !Number.isNaN(Date.parse(v))),
    url: z.string().min(1).max(2048),
    print: z.record(z.string().max(400), PART),
    authored: z.string().max(64).nullable(),
    delivery: z.string().min(1).max(256),
    unconfirmed: z.literal(true).optional(),
    unlisted: z.literal(true).optional(),
    version: z.string().min(1).max(64).optional(),
    history: z
      .object({ id: z.string().min(1).max(200), revision: z.number().int().nonnegative() })
      .strict()
      .nullable()
      .optional()
  })
  .strict();

/** The records kept at `path`: none while there is no file, or when it is not one this app wrote. `unread`: a file there that cannot be read now, never written over. */
export async function readPublishRecords(path: string): Promise<{ records: PublishRecords; unread?: true }> {
  let raw: unknown;
  try {
    const dir = await fs.lstat(dirname(path)).catch(() => null);
    if (dir && !dir.isDirectory()) return { records: {}, unread: true };
    raw = JSON.parse((await readRegularFile(path, MAX_FILE_BYTES)).toString('utf8'));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code && code !== 'ENOENT' && code !== 'ELOOP' ? { records: {}, unread: true } : { records: {} };
  }
  const records: PublishRecords = {};
  for (const slot of SLOTS) {
    const one = RECORD.safeParse((raw as Partial<Record<PublishSlot, unknown>> | null)?.[slot]);
    if (one.success) records[slot] = one.data as PublishRecord;
  }
  // Each destination's (#4559) on its own: one that is not the app's is none, and the others are kept.
  const listed = (raw as { destinations?: unknown } | null)?.destinations;
  if (listed && typeof listed === 'object' && !Array.isArray(listed)) {
    const kept: Record<string, PublishRecord> = {};
    for (const [id, v] of Object.entries(listed).slice(0, 50)) {
      const one = RECORD.safeParse(v);
      if (/^hd_[0-9a-f]{24}$/.test(id) && one.success && one.data.bindingId === id) kept[id] = one.data as PublishRecord;
    }
    if (Object.keys(kept).length) records.destinations = kept;
  }
  const preview = RECORD.safeParse((raw as { preview?: unknown } | null)?.preview);
  if (preview.success) records.preview = preview.data as PublishRecord;
  return { records };
}

/** Write `records` whole at `path`. Resolves with whether it was written. */
export async function writePublishRecords(path: string, records: PublishRecords): Promise<boolean> {
  const dir = await fs.lstat(dirname(path)).catch(() => null);
  if (!dir?.isDirectory()) return false;
  const text = toJson(records);
  // Never a file too large to read back: read, it would be taken as none, and the next write would lose every record.
  if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) return false;
  return atomicWrite(path, text);
}

/** A Git repository as the editor names it: its host and path. */
const repositoryName = (url: string) => {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname.replace(/\/+$/, '').replace(/\.git$/, '')}`;
  } catch {
    return url;
  }
};

const siteHost = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** What Versions calls the version of the project that was published (#2649): where it went, at most as long as a name may be. */
export function publishVersionName(label: string, url: string, by: PublishBy): string {
  const name = `Published to ${label}, ${by === 'git' ? repositoryName(url) : siteHost(url)}`;
  return name.length > VERSION_NAME_MAX ? `${name.slice(0, VERSION_NAME_MAX - 1)}…` : name;
}

/**
 * Whether the website of the project in `dir` is what its bound target was last published with: of the host and the Git
 * repository, the one published to most recently, and the host while neither has been. Null with no target.
 * `authored` is the website's hand-written files now, or null while they are not known.
 */
export function publishStatus(
  targets: PublishTargets,
  records: PublishRecords,
  dir: string,
  print: () => WebsitePrint,
  authored: string | null
): PublishStatus | null {
  const known = (by: PublishBy) => {
    const target = targets[by];
    // The host's record for the target bound now: its static site's or its full site's, whichever that is.
    const kept = by === 'host' ? [records.host, records.hostFull].find((r) => r?.bindingId === target?.bindingId) : records[by];
    const record = kept && kept.dir === dir && kept.bindingId === target?.bindingId ? kept : null;
    const last = target?.last ?? null;
    // The binding knows of a later delivery than the record (which could not be written): nothing to compare with it.
    const newer = !!last && (!record || (record.delivery !== last.delivery && Date.parse(last.at) > Date.parse(record.publishedAt)));
    return { record, newer, at: newer ? last!.at : (record?.publishedAt ?? null) };
  };
  const timeOf = (by: PublishBy) => Date.parse(known(by).at ?? '1970-01-01T00:00:00Z');
  // A stable sort: the host comes first while neither has been published to.
  const by = (['host', 'git'] as const).filter((b) => targets[b]).sort((a, b) => timeOf(b) - timeOf(a))[0];
  if (!by) return null;
  // The website as it would be built now, worked out once however many targets ask.
  let printedNow: WebsitePrint | undefined;
  const printNow = () => (printedNow ??= print());
  const differs = (then: PublishRecord) =>
    changedParts(then.print, printNow()).length > 0 || (then.authored !== null && authored !== null && then.authored !== authored);
  const stateOf = ({ record, newer, at }: ReturnType<typeof known>): PublishStatus['state'] =>
    !at ? 'never' : newer || !record || record.unconfirmed || differs(record) ? 'changes' : 'live';
  const { record, newer, at } = known(by);
  const state = stateOf({ record, newer, at });
  // Publish changes goes to the host, whichever target was published to last (#2650): its own state and last publish,
  // whatever a Git repository published to since says (#2898).
  const bound = targets.host;
  // Which entries the host's site has as they are now, by what the project would build (#3261 follow-up): an entry new
  // to the site, changed since, or gone from it (a draft again, or deleted) is waiting for the next publish there. Known
  // only from a record of what was delivered; unknown (absent) with none, or with a later delivery it doesn't describe.
  const entriesOf = (k: ReturnType<typeof known>): Record<string, 'new' | 'changed' | 'removed'> | undefined => {
    if (!k.record || k.newer || k.record.unconfirmed) return undefined;
    const then = k.record.print;
    const now = printNow();
    const out: Record<string, 'new' | 'changed' | 'removed'> = {};
    for (const key of changedParts(then, now)) {
      if (!key.startsWith('entry:')) continue;
      out[key.slice(6)] = !Object.hasOwn(then, key) ? 'new' : !Object.hasOwn(now, key) ? 'removed' : 'changed';
    }
    return out;
  };
  /**
   * What changed since the publish `k` speaks of, and where History stood as it was taken (#5310): only from a record of
   * what was delivered there, heard to finish, with no later delivery it doesn't describe.
   */
  const sinceOf = (k: ReturnType<typeof known>): PublishedSince => {
    if (!k.record || k.newer || k.record.unconfirmed) return {};
    const then = k.record;
    const found = unexportedChanges(then.print, printNow());
    const handEdited = then.authored !== null && authored !== null && then.authored !== authored;
    const changes =
      found || handEdited
        ? { ...(found ?? { pages: [], entries: [], shared: [] }), ...(handEdited ? { authored: true as const } : {}) }
        : null;
    return { ...(changes ? { changes } : {}), ...(then.history !== undefined ? { history: then.history } : {}) };
  };
  const ofHost = (k: ReturnType<typeof known>) => {
    const entries = entriesOf(k);
    return {
      state: by === 'host' ? state : stateOf(k),
      ...(k.at ? { publishedAt: k.at } : {}),
      ...(bound?.checkFailed && k.at ? { checkFailed: bound.checkFailed } : {}),
      ...(entries ? { entries } : {}),
      ...sinceOf(k)
    };
  };
  const hostTarget = bound
    ? {
        hostTarget: {
          bindingId: bound.bindingId,
          host: bound.label,
          site: bound.url ? siteHost(bound.url) : bound.siteName,
          provider: bound.provider,
          ...(bound.url ? { url: bound.url } : {}),
          ...(bound.preview ? { preview: { url: bound.preview.url, createdAt: bound.preview.createdAt } } : {}),
          ...ofHost(by === 'host' ? { record, newer, at } : known('host'))
        }
      }
    : {};
  const when = at ? { publishedAt: at } : {};
  const since = sinceOf({ record, newer, at });
  // The saved version the publish target holds (#4216): the host's, which Publish changes sends to, whatever a Git
  // repository was published to since; the repository's while no host is bound. Only from a delivery the target itself
  // says it has now, heard to finish, with its version listed.
  const liveBy: PublishBy = targets.host ? 'host' : 'git';
  const live = known(liveBy).record;
  const liveVersion =
    live?.version && !live.unconfirmed && !live.unlisted && targets[liveBy]?.last?.delivery === live.delivery
      ? {
          liveVersion: {
            id: live.version,
            by: liveBy,
            site: liveBy === 'git' ? repositoryName(targets.git!.url) : siteHost(live.url)
          }
        }
      : {};
  if (by === 'git') {
    const git = targets.git!;
    return {
      state,
      by,
      host: 'Git',
      site: repositoryName(git.url),
      address: git.url,
      branch: git.branch,
      ...hostTarget,
      ...when,
      ...liveVersion,
      ...since
    };
  }
  const host = targets.host!;
  // The address of the delivery spoken of: the binding's when it knows of a later one than the record.
  const url = (newer ? null : record?.url) ?? host.url;
  return {
    state,
    by,
    host: host.label,
    site: url ? siteHost(url) : host.siteName,
    address: url ?? host.siteName,
    ...(host.checkFailed && at ? { checkFailed: host.checkFailed } : {}),
    ...hostTarget,
    ...when,
    ...liveVersion,
    ...since
  };
}

/**
 * Whether the website has changed since the preview the host's target keeps was built (#6977), from the record of that
 * very preview: never from revisions, which say nothing across openings. `printThen` is the website as it would be
 * built now for the preview's own day and moment, which publishing it live builds for, so time passing alone is no
 * change. `unknown` when it can't be compared: no record of it here, or hand-written files that can't be read. `same`
 * is only what this sees: whether the build is the very one previewed is for publishing it live to check.
 */
export function previewStatus(
  host: PublishTargets['host'],
  records: PublishRecords,
  dir: string,
  printThen: (preview: { day: string; at: number }) => WebsitePrint,
  authored: string | null
): { deployId: string; state: 'same' | 'changes' | 'unknown' } | undefined {
  const preview = host?.preview;
  if (!host || !preview) return undefined;
  const { deployId } = preview;
  const record = records.preview;
  if (!record || record.dir !== dir || record.bindingId !== host.bindingId || record.delivery !== deployId)
    return { deployId, state: 'unknown' };
  if (changedParts(record.print, printThen(preview)).length > 0) return { deployId, state: 'changes' };
  if (record.authored === null || authored === null) return { deployId, state: 'unknown' };
  return { deployId, state: record.authored === authored ? 'same' : 'changes' };
}

/**
 * Each named destination's status (#4559), in the order they are kept: up to date, changes since its last publish (or
 * one that may not have arrived), or nothing published there yet, each from its own record alone. `printNow` is the
 * website as it would be built now, worked out once however many destinations ask.
 */
export function destinationStatuses(
  destinations: readonly DestinationTarget[],
  records: PublishRecords,
  dir: string,
  printNow: () => WebsitePrint,
  authored: string | null
): NonNullable<PublishStatus['destinations']> {
  let printed: WebsitePrint | undefined;
  const now = () => (printed ??= printNow());
  return destinations.map((d) => {
    const kept = records.destinations?.[d.id];
    const record = kept && kept.dir === dir && kept.bindingId === d.id ? kept : null;
    const last = d.last;
    // The destination knows of a later delivery than the record (which could not be written): nothing to compare with it.
    const newer = !!last && (!record || (record.delivery !== last.delivery && Date.parse(last.at) > Date.parse(record.publishedAt)));
    const at = newer ? last!.at : (record?.publishedAt ?? null);
    const differs = (then: PublishRecord) =>
      changedParts(then.print, now()).length > 0 || (then.authored !== null && authored !== null && then.authored !== authored);
    const state: 'live' | 'changes' | 'never' = !at
      ? 'never'
      : newer || !record || record.unconfirmed || differs(record)
        ? 'changes'
        : 'live';
    const url = (newer ? null : record?.url) ?? d.url;
    return {
      id: d.id,
      name: d.name,
      host: d.label,
      site: url ? siteHost(url) : d.siteName,
      state,
      ...(url ? { url } : {}),
      ...(at ? { publishedAt: at } : {})
    };
  });
}
