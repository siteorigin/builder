/**
 * What Packages asks the public npm registry (#4631), once the author has let it for the project: packages that match
 * a search, and what the registry says of one (its latest version or the one set up, its first publication, its
 * downloads last week). Requests go only to the registry and its download counts, over HTTPS, without credentials,
 * never following a redirect, each within a deadline and read no further than its cap. Nothing here installs
 * anything: a package is added as every package is (packages.ts), by npm with install scripts off.
 */
import type { PackageCaution, PackageRegistryDetails, PackageSearchHit, RegistryResult } from '@shared/api';
import { packageOf } from '../codecheck';
import { npmModule } from './manager';
import { safeFetch } from '../safe-fetch';
import { hasInstallScripts, licenseOf, sourceAddress, webAddress } from './packages';

export const REGISTRY = 'https://registry.npmjs.org/';
export const DOWNLOADS = 'https://api.npmjs.org/downloads/point/last-week/';
/** The only hosts Packages asks. */
const HOSTS = new Set(['registry.npmjs.org', 'api.npmjs.org']);

/** A package's whole record (every version's manifest), read no further than this. */
export const PACKUMENT_MAX = 4 * 1024 * 1024;
const SEARCH_MAX = 512 * 1024;
/** One version's manifest, asked for when the whole record is too large. */
const MANIFEST_MAX = 512 * 1024;
const DOWNLOADS_MAX = 32 * 1024;
const PACKUMENT_MS = 10_000;
const SEARCH_MS = 6_000;
const DOWNLOADS_MS = 6_000;
/** Matches a search shows. */
export const SEARCH_SIZE = 10;

/** First published less than this long ago: very new. */
export const VERY_NEW_MS = 14 * 24 * 60 * 60 * 1000;
/** Downloaded fewer times than this last week: few downloads. */
export const FEW_DOWNLOADS = 500;

export type Fetcher = (url: string, init: RequestInit & { maxBytes?: number; timeoutMs?: number }) => Promise<Response>;

/** The registry asked through safeFetch (#4573): HTTPS only, no redirect followed, read no further than `maxBytes`. */
const platformFetch: Fetcher = async (url, init) => {
  const got = await safeFetch(url, {
    maxBytes: init.maxBytes ?? PACKUMENT_MAX,
    timeoutMs: init.timeoutMs ?? PACKUMENT_MS,
    signal: init.signal ?? undefined,
    httpsOnly: true,
    redirects: 'refuse',
    statuses: 'any',
    accept: 'application/json',
    ...(typeof init.body === 'string' ? { post: { body: init.body, type: 'application/json' } } : {})
  });
  if (!got.ok) {
    if (got.code === 'too-large') throw new RegistryError('The npm registry’s answer is larger than Packages reads.', false, false, true);
    throw new Error(got.message);
  }
  return new Response(new Uint8Array(got.bytes ?? Buffer.alloc(0)), {
    status: got.status,
    headers: { 'content-type': got.contentType }
  });
};

/** Why the registry couldn't answer, as the author is told; `retry` when trying again may help. */
export class RegistryError extends Error {
  constructor(
    message: string,
    readonly retry: boolean,
    readonly notFound = false,
    readonly tooLarge = false
  ) {
    super(message);
  }
}

const OFFLINE = 'The npm registry couldn’t be reached. Check the internet connection, then try again.';

/**
 * JSON from the registry at `url`, within `ms` (the answer and its body both) and read no further than `maxBytes`,
 * refusing a redirect: what it would lead to is never asked. `what` names it to the author. With `post`, that JSON is
 * sent to it (#4632), and nothing else.
 */
export async function fetchRegistryJson(
  url: string,
  { maxBytes, ms, what, post }: { maxBytes: number; ms: number; what: string; post?: string },
  fetcher: Fetcher = platformFetch,
  signal?: AbortSignal
): Promise<unknown> {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !HOSTS.has(u.hostname))
    throw new RegistryError(`Packages asks only the public npm registry, not ${u.hostname}.`, false);
  const timeout = AbortSignal.timeout(ms);
  const both = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const failed = (e: unknown): RegistryError => {
    if (e instanceof RegistryError) return e;
    if (signal?.aborted) return new RegistryError('The request to the npm registry was stopped.', true);
    if (timeout.aborted) return new RegistryError(`The npm registry took too long to send ${what}. Try again.`, true);
    return new RegistryError(OFFLINE, true);
  };
  let res: Response;
  try {
    res = await fetcher(u.href, {
      signal: both,
      redirect: 'manual',
      credentials: 'omit',
      ...(post === undefined
        ? { headers: { accept: 'application/json' } }
        : { method: 'POST', body: post, headers: { accept: 'application/json', 'content-type': 'application/json' } }),
      maxBytes,
      timeoutMs: ms
    });
  } catch (e) {
    throw failed(e);
  }
  // Told to stop sending, never waited for: a sender that doesn't stop can't hold the answer up.
  const refuse = (e: RegistryError): never => {
    void res.body?.cancel().catch(() => undefined);
    throw e;
  };
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400))
    return refuse(new RegistryError(`The npm registry sent ${what} somewhere else, which Packages doesn’t follow.`, false));
  if (res.status === 404) return refuse(new RegistryError(`The npm registry has no ${what}.`, false, true));
  if (res.status === 429 || res.status >= 500)
    return refuse(new RegistryError(`The npm registry is busy (error ${res.status}). Try again in a moment.`, true));
  if (!res.ok || !res.body) return refuse(new RegistryError(`The npm registry couldn’t send ${what} (error ${res.status}).`, false));
  const tooLarge = new RegistryError(`The npm registry’s ${what} is larger than Packages reads.`, false, false, true);
  const length = Number(res.headers.get('content-length'));
  if (Number.isFinite(length) && length > maxBytes) return refuse(tooLarge);
  const chunks: Uint8Array[] = [];
  let read = 0;
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      read += value.byteLength;
      if (read > maxBytes) {
        void reader.cancel().catch(() => undefined);
        throw tooLarge;
      }
      chunks.push(value);
    }
  } catch (e) {
    throw failed(e);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new RegistryError(`The npm registry sent ${what} Packages can’t read.`, false);
  }
}

const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const text = (v: unknown, max = 500): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** Whether `name` is a package name the registry can have, so it is never put in an address otherwise. */
export function registryName(name: unknown): name is string {
  if (typeof name !== 'string' || name.length > 214 || packageOf(name) !== name) return false;
  return npmModule<(n: string) => { validForNewPackages: boolean; validForOldPackages: boolean }>('validate-npm-package-name')(name)
    .validForOldPackages;
}

/** A name as a path in the registry's addresses: a scope's slash escaped for a package's record (`@a%2fb`), kept for its downloads. */
const recordPath = (name: string) => name.replace('/', '%2f');
const downloadsPath = (name: string) =>
  name
    .split('/')
    .map((part) => (part.startsWith('@') ? `@${encodeURIComponent(part.slice(1))}` : encodeURIComponent(part)))
    .join('/');

/** The packages the registry finds for `query`, at their latest versions, each name checked. */
export async function searchRegistry(query: string, fetcher: Fetcher = platformFetch, signal?: AbortSignal): Promise<PackageSearchHit[]> {
  const q = query.trim().slice(0, 200);
  if (!q) return [];
  const url = `${REGISTRY}-/v1/search?${new URLSearchParams({ text: q, size: String(SEARCH_SIZE) })}`;
  const body = record(await fetchRegistryJson(url, { maxBytes: SEARCH_MAX, ms: SEARCH_MS, what: 'search results' }, fetcher, signal));
  if (!Array.isArray(body.objects)) throw new RegistryError('The npm registry sent search results Packages can’t read.', false);
  const hits: PackageSearchHit[] = [];
  for (const o of body.objects) {
    const p = record(record(o).package);
    const version = text(p.version, 100);
    if (!registryName(p.name) || !version || hits.some((h) => h.name === p.name)) continue;
    hits.push({ name: p.name, version, description: text(p.description) });
  }
  return hits;
}

/** The cautions of what the registry says of a package (#4631), as of `now`: never a reason not to add it. */
export function cautionsOf(d: Omit<PackageRegistryDetails, 'cautions'>, now: number): PackageCaution[] {
  const cautions: PackageCaution[] = [];
  if (d.deprecated) cautions.push('deprecated');
  const created = d.created ? Date.parse(d.created) : NaN;
  if (Number.isFinite(created) && now - created < VERY_NEW_MS) cautions.push('very-new');
  if (d.weeklyDownloads !== null && d.weeklyDownloads < FEW_DOWNLOADS) cautions.push('few-downloads');
  if (d.installScripts) cautions.push('install-scripts');
  return cautions;
}

/** Whether a version's manifest asks npm to run install scripts, a native build (`gypfile`) included. */
const runsScripts = (manifest: Record<string, unknown>) =>
  manifest.hasInstallScript === true || manifest.gypfile === true || hasInstallScripts(record(manifest.scripts));

/**
 * What the registry says of `name`: at `version` when given (the one set up, or a match's version), else its latest;
 * never another version in its place. Its record and its downloads are asked together, and either can be missing
 * (said in `missing`), which leaves the cautions it would give unknown. A record too large to read is made up for by
 * the version's own manifest, which says all but when the package was first published. Only when the record can't
 * be read for a reason worth retrying, or the registry has no such package, is there nothing to show.
 */
export async function registryDetails(
  name: string,
  version: string | null,
  { fetcher = platformFetch, signal, now = Date.now() }: { fetcher?: Fetcher; signal?: AbortSignal; now?: number } = {}
): Promise<PackageRegistryDetails> {
  if (!registryName(name))
    throw new RegistryError(`“${String(name).slice(0, 100)}” isn’t a package name the npm registry can have.`, false);
  const [packument, downloads] = await Promise.allSettled([
    fetchRegistryJson(
      `${REGISTRY}${recordPath(name)}`,
      { maxBytes: PACKUMENT_MAX, ms: PACKUMENT_MS, what: `record of “${name}”` },
      fetcher,
      signal
    ),
    fetchRegistryJson(
      `${DOWNLOADS}${downloadsPath(name)}`,
      { maxBytes: DOWNLOADS_MAX, ms: DOWNLOADS_MS, what: `download count of “${name}”` },
      fetcher,
      signal
    )
  ]);
  const missing: PackageRegistryDetails['missing'] = {};
  let doc: Record<string, unknown> | null = null;
  let manifest: Record<string, unknown> | null = null;
  if (packument.status === 'rejected') {
    const e = packument.reason;
    // Nothing to show of a package the registry doesn't have, or when trying again may bring its record.
    if (!(e instanceof RegistryError)) throw new RegistryError(OFFLINE, true);
    if (e.notFound || e.retry) throw e;
    missing.record = e.message;
    if (e.tooLarge) {
      const v = version ?? 'latest';
      try {
        manifest = record(
          await fetchRegistryJson(
            `${REGISTRY}${recordPath(name)}/${encodeURIComponent(v)}`,
            { maxBytes: MANIFEST_MAX, ms: SEARCH_MS, what: `manifest of “${name}” ${v}` },
            fetcher,
            signal
          )
        );
        missing.record = `The npm registry’s record of “${name}” is larger than Packages reads, so when it was first published is unknown.`;
      } catch (m) {
        if (m instanceof RegistryError && m.retry) missing.retry = true;
      }
    }
  } else {
    doc = record(packument.value);
    const versions = record(doc.versions);
    const at = version ?? text(record(doc['dist-tags']).latest, 100);
    if (at && Object.hasOwn(versions, at)) manifest = record(versions[at]);
    else missing.record = `The npm registry has no ${version ? `version ${version}` : 'latest version'} of “${name}”.`;
  }
  const at = manifest ? text(manifest.version, 100) : null;
  // A manifest that names another version than asked is no account of the one asked about.
  if (manifest && version && at !== version) {
    manifest = null;
    missing.record = `The npm registry has no version ${version} of “${name}”.`;
  }
  let weeklyDownloads: number | null = null;
  if (downloads.status === 'fulfilled') {
    const n = record(downloads.value).downloads;
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0) weeklyDownloads = n;
    else missing.downloads = `The npm registry sent a download count of “${name}” Packages can’t read.`;
  } else {
    missing.downloads = (downloads.reason as Error).message;
    if (!(downloads.reason instanceof RegistryError) || downloads.reason.retry) missing.retry = true;
  }
  const created = text(record(doc?.time).created, 40);
  const details: Omit<PackageRegistryDetails, 'cautions'> = {
    name,
    version: manifest ? at : null,
    description: text(manifest?.description) ?? text(doc?.description),
    license: licenseOf(manifest?.license ?? doc?.license),
    homepage: webAddress(manifest?.homepage ?? doc?.homepage),
    repository: sourceAddress(manifest?.repository ?? doc?.repository),
    deprecated: manifest && typeof manifest.deprecated === 'string' && manifest.deprecated ? manifest.deprecated.slice(0, 500) : null,
    created: created && Number.isFinite(Date.parse(created)) ? created : null,
    weeklyDownloads,
    installScripts: manifest ? runsScripts(manifest) : null,
    missing
  };
  return { ...details, cautions: cautionsOf(details, now) };
}

/** `run` as the renderer is answered: its value, or why the registry couldn't give it. */
export async function registryResult<T>(run: () => Promise<T>): Promise<RegistryResult<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (e) {
    return e instanceof RegistryError
      ? { ok: false, message: e.message, retry: e.retry }
      : { ok: false, message: (e as Error)?.message || OFFLINE, retry: true };
  }
}
