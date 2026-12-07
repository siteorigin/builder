/**
 * Finding an author's R2 buckets with a Cloudflare API token (#4643), which is used for this once and never kept. The
 * token's ID and the SHA-256 of its value are the S3 keys R2 accepts for it (Cloudflare's R2 authentication docs), so a
 * token that may read and write R2 connects a bucket without keys of its own: only those derived keys are kept, never
 * the token. A token that may only list buckets is refused by the bucket when it is saved, and the author enters keys.
 */
import { discard, readReply, type MediaTransport } from './net';
import { MediaHostError, statusProblem } from './adapter';
import { sha256Hex } from './sigv4';
import { R2_JURISDICTIONS, type R2Jurisdiction } from '@shared/media-hosts';

const API = 'https://api.cloudflare.com/client/v4';
/** An R2 account's ID: 32 hex digits. */
export const R2_ACCOUNT_RE = /^[0-9a-f]{32}$/;
/** The most accounts, and buckets in each, that discovery reads. */
const MAX_ACCOUNTS = 20;
const MAX_BUCKETS = 200;

export interface R2BucketFound {
  accountId: string;
  accountName: string;
  jurisdiction: R2Jurisdiction;
  bucket: string;
  publicBaseUrl: string | null;
}

export interface R2Discovery {
  buckets: R2BucketFound[];
  /** The S3 keys the token stands for. */
  credentials: { accessKeyId: string; secretAccessKey: string };
}

type Envelope = { success?: boolean; result?: unknown; result_info?: { cursor?: string } };

export async function discoverR2Buckets(
  token: string,
  accountId: string | undefined,
  transport: MediaTransport,
  signal?: AbortSignal
): Promise<R2Discovery> {
  /** An API answer; a bucket's, in jurisdiction `j` (each is listed apart). */
  const get = async (path: string, j: R2Jurisdiction = 'default'): Promise<{ status: number; body: Envelope | null }> => {
    const res = await transport({
      method: 'GET',
      url: `${API}${path}`,
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(j === 'default' ? {} : { 'cf-r2-jurisdiction': j }) },
      signal
    });
    if (res.status !== 200) {
      discard(res);
      return { status: res.status, body: null };
    }
    try {
      return { status: 200, body: JSON.parse(await readReply(res)) as Envelope };
    } catch {
      return { status: 200, body: null };
    }
  };
  const refused = (status: number) =>
    status === 401 || status === 403
      ? new MediaHostError('Cloudflare refused the token. Use an API token that may read and write Workers R2 Storage.')
      : new MediaHostError(statusProblem(status, 'Cloudflare'));

  // An account's own token is verified through its account, a user's token through the user.
  let verified = accountId ? await get(`/accounts/${accountId}/tokens/verify`) : null;
  if (!verified?.body?.success) verified = await get('/user/tokens/verify');
  const tokenId = (verified.body?.result as { id?: unknown } | undefined)?.id;
  if (!verified.body?.success || typeof tokenId !== 'string' || !/^[A-Za-z0-9]{1,64}$/.test(tokenId))
    throw verified.status === 200 && !accountId
      ? new MediaHostError('Cloudflare could not verify the token. For an account’s own token, enter the account ID too.')
      : refused(verified.status);

  let accounts: Array<{ id: string; name: string }>;
  if (accountId) accounts = [{ id: accountId, name: accountId }];
  else {
    const listed = await get('/accounts?per_page=50');
    if (!listed.body?.success || !Array.isArray(listed.body.result)) throw refused(listed.status);
    accounts = (listed.body.result as Array<{ id?: unknown; name?: unknown }>)
      .filter((a) => typeof a.id === 'string' && R2_ACCOUNT_RE.test(a.id))
      .slice(0, MAX_ACCOUNTS)
      .map((a) => ({ id: a.id as string, name: typeof a.name === 'string' && a.name ? a.name : (a.id as string) }));
  }

  const buckets: R2BucketFound[] = [];
  for (const account of accounts) {
    let readable = false;
    let refusal = 0;
    for (const jurisdiction of R2_JURISDICTIONS) {
      const names: string[] = [];
      let cursor = '';
      do {
        const page = await get(
          `/accounts/${account.id}/r2/buckets?per_page=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
          jurisdiction
        );
        // A jurisdiction the account is not in, or whose buckets the token may not read, is passed over: Cloudflare
        // refuses it (400, 403, 404). Anything else (too many requests, a failure of Cloudflare's) would leave the list
        // incomplete without saying so, so it fails the discovery.
        if (!page.body?.success) {
          // Only a jurisdiction's first page may be refused: a later one leaves its list part read.
          if (cursor || page.status === 200 || ![400, 401, 403, 404].includes(page.status)) throw refused(page.status);
          refusal ||= page.status;
          break;
        }
        readable = true;
        const list = (page.body.result as { buckets?: Array<{ name?: unknown }> } | undefined)?.buckets ?? [];
        for (const b of list) if (typeof b?.name === 'string') names.push(b.name);
        cursor = typeof page.body.result_info?.cursor === 'string' ? page.body.result_info.cursor : '';
      } while (cursor && names.length < MAX_BUCKETS);
      for (const bucket of names.slice(0, MAX_BUCKETS))
        buckets.push({
          accountId: account.id,
          accountName: account.name,
          jurisdiction,
          bucket,
          publicBaseUrl: await publicDomain((path) => get(path, jurisdiction), account.id, bucket)
        });
    }
    // The account the author named must show its buckets somewhere; others the token cannot read are passed over.
    if (accountId && !readable) throw refused(refusal);
  }
  return { buckets, credentials: { accessKeyId: tokenId, secretAccessKey: sha256Hex(token) } };
}

/** The address a bucket is served at: an active custom domain first, else its r2.dev address while that is on. */
async function publicDomain(
  get: (path: string) => Promise<{ status: number; body: Envelope | null }>,
  accountId: string,
  bucket: string
): Promise<string | null> {
  const base = `/accounts/${accountId}/r2/buckets/${encodeURIComponent(bucket)}/domains`;
  const custom = await get(`${base}/custom`).catch(() => null);
  const domains = (custom?.body?.result as { domains?: Array<{ domain?: unknown; enabled?: unknown }> } | undefined)?.domains ?? [];
  const on = domains.find((d) => d?.enabled === true && typeof d.domain === 'string' && /^[a-z0-9.-]+$/i.test(d.domain));
  if (on) return `https://${(on.domain as string).toLowerCase()}/`;
  const managed = await get(`${base}/managed`).catch(() => null);
  const m = managed?.body?.result as { domain?: unknown; enabled?: unknown } | undefined;
  return m?.enabled === true && typeof m.domain === 'string' && /^[a-z0-9.-]+$/i.test(m.domain)
    ? `https://${m.domain.toLowerCase()}/`
    : null;
}
