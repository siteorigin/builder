/**
 * A Bunny Storage zone as a media host (#4643), through Bunny's Storage API with the zone's password: a folder lists as
 * JSON, a file is written with PUT and removed with DELETE. Bunny makes a folder only by writing a file in it, so a new
 * folder holds a hidden marker file (FOLDER_MARKER), which no listing shows. Bunny has no copy or rename, so a rename
 * downloads the file and uploads it under its new name before the old one is removed.
 *
 * Discovery reads the zones an account API key reaches from Bunny's own API, with each zone's password and the pull zone
 * that serves it: the key is used for that once and never kept, and the passwords stay in the main process.
 */
import { discard, readReply, type MediaResponse, type MediaTransport } from './net';
import { MediaHostError, statusProblem, type AdapterListing, type MediaHostAdapter } from './adapter';
import { encodeKeyPath, uriEncode } from './sigv4';
import { BUNNY_STORAGE_HOSTS, isBunnyStorageHost, MEDIA_HOST_LIST_MAX } from '@shared/media-hosts';

/** The file a new folder holds so that Bunny keeps it: never listed. */
export const FOLDER_MARKER = '.keep';
/** A zone's name as Bunny allows it. */
export const BUNNY_ZONE_RE = /^[A-Za-z0-9-]{1,64}$/;

const WHAT = 'The storage zone';

export function createBunnyAdapter(
  zone: { zone: string; storageHost: string },
  password: string,
  transport: MediaTransport
): MediaHostAdapter {
  if (!isBunnyStorageHost(zone.storageHost)) throw new MediaHostError('That is not one of Bunny Storage’s regions.');
  const url = (key: string) => `https://${zone.storageHost}/${uriEncode(zone.zone)}/${encodeKeyPath(key)}`;
  const headers = (extra: Record<string, string> = {}) => ({ accesskey: password, ...extra });

  async function fail(res: MediaResponse): Promise<never> {
    discard(res);
    if (res.status === 401)
      throw new MediaHostError('The storage zone refused the password. Use the zone’s password from its FTP & API Access page.');
    throw new MediaHostError(statusProblem(res.status, WHAT));
  }

  async function listing(folder: string, signal?: AbortSignal): Promise<AdapterListing> {
    // A folder is asked for with its slash; the top is the zone's own.
    const res = await transport({ method: 'GET', url: url(folder), headers: headers({ accept: 'application/json' }), signal });
    if (res.status === 404 && folder) {
      discard(res);
      return { folders: [], files: [], truncated: false };
    }
    if (res.status !== 200) return fail(res);
    let entries: unknown;
    try {
      entries = JSON.parse(await readReply(res));
    } catch {
      throw new MediaHostError('The storage zone answered with something other than a listing.');
    }
    if (!Array.isArray(entries)) throw new MediaHostError('The storage zone answered with something other than a listing.');
    const out: AdapterListing = { folders: [], files: [], truncated: false };
    for (const e of entries as Array<Record<string, unknown>>) {
      const name = typeof e?.ObjectName === 'string' ? e.ObjectName : '';
      if (!name || name.includes('/') || name === FOLDER_MARKER) continue;
      if (out.folders.length + out.files.length >= MEDIA_HOST_LIST_MAX) {
        out.truncated = true;
        break;
      }
      if (e.IsDirectory === true) out.folders.push(`${folder}${name}/`);
      else {
        // Bunny's times are UTC, written without a zone.
        const at =
          typeof e.LastChanged === 'string'
            ? Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(e.LastChanged) ? e.LastChanged : `${e.LastChanged}Z`)
            : NaN;
        out.files.push({ key: `${folder}${name}`, size: Number(e.Length) || 0, modified: Number.isFinite(at) ? at : null });
      }
    }
    return out;
  }

  return {
    async probe(signal) {
      await listing('', signal);
    },
    list: listing,
    async stat(key, signal) {
      const at = key.lastIndexOf('/');
      const found = (await listing(key.slice(0, at + 1), signal)).files.find((f) => f.key === key);
      return found ? { size: found.size } : null;
    },
    async put(key, body, contentType, signal) {
      const res = await transport({
        method: 'PUT',
        url: url(key),
        headers: headers({ 'content-type': contentType }),
        body: { stream: body.open(), length: body.length },
        signal,
        kind: 'transfer'
      });
      if (res.status !== 201 && res.status !== 200) return fail(res);
      discard(res);
    },
    async createFolder(folder, signal) {
      const res = await transport({
        method: 'PUT',
        url: url(`${folder}${FOLDER_MARKER}`),
        headers: headers(),
        body: Buffer.alloc(0),
        signal
      });
      if (res.status !== 201 && res.status !== 200) return fail(res);
      discard(res);
    },
    async copy(from, to, size, contentType, signal) {
      const got = await transport({ method: 'GET', url: url(from), headers: headers(), signal, kind: 'transfer' });
      if (got.status !== 200) return fail(got);
      const length = Number(got.headers['content-length']);
      if (Number.isFinite(length) && length !== size) {
        discard(got);
        throw new MediaHostError('The file changed while it was being renamed. Try again.');
      }
      const res = await transport({
        method: 'PUT',
        url: url(to),
        headers: headers({ 'content-type': contentType }),
        body: { stream: got.body, length: size },
        signal,
        kind: 'transfer'
      });
      if (res.status !== 201 && res.status !== 200) return fail(res);
      discard(res);
    },
    async remove(key, signal) {
      const res = await transport({ method: 'DELETE', url: url(key), headers: headers(), signal });
      if (res.status !== 200 && res.status !== 204) return fail(res);
      discard(res);
    }
  };
}

/** A zone an account API key reaches: its password stays here. */
export interface BunnyZoneFound {
  zone: string;
  storageHost: string;
  password: string;
  publicBaseUrl: string | null;
}

/** The public address a zone is served at: its pull zone's own host name with a certificate, else its b-cdn.net one. */
function pullZoneBase(pullZones: unknown): string | null {
  if (!Array.isArray(pullZones)) return null;
  for (const pz of pullZones as Array<Record<string, unknown>>) {
    const names = Array.isArray(pz?.Hostnames) ? (pz.Hostnames as Array<Record<string, unknown>>) : [];
    const custom = names.find((h) => h?.IsSystemHostname === false && h?.HasCertificate === true && typeof h.Value === 'string');
    const system = names.find((h) => h?.IsSystemHostname === true && typeof h.Value === 'string');
    const host = (custom?.Value ?? system?.Value ?? (typeof pz?.Name === 'string' && pz.Name ? `${pz.Name}.b-cdn.net` : null)) as
      string | null;
    if (host && /^[a-z0-9.-]+$/i.test(host)) return `https://${host.toLowerCase()}/`;
  }
  return null;
}

/** The storage zones `apiKey` reaches, from Bunny's API. */
export async function discoverBunnyZones(apiKey: string, transport: MediaTransport, signal?: AbortSignal): Promise<BunnyZoneFound[]> {
  const res = await transport({
    method: 'GET',
    url: 'https://api.bunny.net/storagezone?page=0&perPage=1000&includeDeleted=false',
    headers: { accesskey: apiKey, accept: 'application/json' },
    signal
  });
  if (res.status === 401 || res.status === 403) {
    discard(res);
    throw new MediaHostError('Bunny refused the API key. Use the key from Account settings › API.');
  }
  if (res.status !== 200) {
    discard(res);
    throw new MediaHostError(statusProblem(res.status, 'Bunny'));
  }
  let body: unknown;
  try {
    body = JSON.parse(await readReply(res));
  } catch {
    throw new MediaHostError('Bunny answered with something other than a list of storage zones.');
  }
  const zones = Array.isArray(body)
    ? body
    : Array.isArray((body as { Items?: unknown })?.Items)
      ? (body as { Items: unknown[] }).Items
      : null;
  if (!zones) throw new MediaHostError('Bunny answered with something other than a list of storage zones.');
  const out: BunnyZoneFound[] = [];
  for (const z of zones as Array<Record<string, unknown>>) {
    if (!z || z.Deleted === true || typeof z.Name !== 'string' || !BUNNY_ZONE_RE.test(z.Name)) continue;
    if (typeof z.Password !== 'string' || !z.Password) continue;
    const region = typeof z.Region === 'string' ? z.Region.toUpperCase() : '';
    const storageHost = BUNNY_STORAGE_HOSTS[region] ?? (isBunnyStorageHost(z.StorageHostname) ? (z.StorageHostname as string) : null);
    if (!storageHost) continue;
    out.push({ zone: z.Name, storageHost, password: z.Password, publicBaseUrl: pullZoneBase(z.PullZones) });
  }
  return out;
}
