/**
 * The free SiteOrigin AI tier's session (#3865; the contract is docs/hosted-ai.md). The first request this app makes
 * creates a random installation secret, kept in `siteorigin-ai-session.json` beside the API keys (mode 0600, encrypted
 * while credential protection is on), and trades it for a short-lived bearer token at `POST /v1/sessions`. The token is
 * kept in memory only and renewed when it is about to expire or the service refuses it. The installation secret is the
 * service's handle on this app's free allowance, so it is never replaced on its own: a refused one is reported.
 *
 * No electron import: the caller passes the file and the origin, so this is tested on its own.
 */
import { randomBytes } from 'node:crypto';
import { safeJson } from '@agent/sse';
import { retryAfter, serviceFailure, SiteOriginAuthError, type SiteOriginAuth } from '@agent/siteorigin';
import { readCredentialFile, writeCredentialFile } from './credential-protection';

/** A token with less than this left is renewed before it is used. */
export const RENEW_BEFORE_MS = 60_000;
/** The longest a token is trusted for, whatever the service says. */
const MAX_LIFETIME_MS = 24 * 60 * 60 * 1000;
/** How long issuing a session may take. */
const ISSUE_TIMEOUT_MS = 20_000;
const TOKEN = /^[\x21-\x7e]{16,4096}$/;

export interface SiteOriginSessionDeps {
  origin: string;
  /** Where the installation secret is kept. */
  file: string;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  read?: (file: string) => Promise<string | null>;
  write?: (file: string, text: string) => Promise<void>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const aborted = () => Object.assign(new Error('Canceled'), { name: 'AbortError' });

/** `p`, or a rejection as soon as `signal` aborts: the work behind `p` goes on for whoever else waits on it. */
function untilAborted<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(aborted());
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(aborted());
    signal.addEventListener('abort', stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

export function createSiteOriginSession(deps: SiteOriginSessionDeps) {
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const now = deps.now ?? Date.now;
  const read = deps.read ?? readCredentialFile;
  const write = deps.write ?? writeCredentialFile;
  let bearer: { token: string; expiresAt: number } | null = null;
  /** The session being issued, shared by every request waiting on it; aborted once none is left. */
  let pending: { promise: Promise<string>; abort: AbortController; waiters: number } | null = null;
  /** Bumped when AI features turn off: a session issued before then is never kept. */
  let epoch = 0;

  /** The saved secrets, by origin. Rejects when the file is there but can't be read, so it is never written over. */
  async function saved(): Promise<Record<string, string>> {
    const text = await read(deps.file);
    const parsed = text === null ? {} : safeJson(text);
    const all = isRecord(parsed) && isRecord(parsed.installations) ? parsed.installations : {};
    return Object.fromEntries(Object.entries(all).filter((e): e is [string, string] => typeof e[1] === 'string' && TOKEN.test(e[1])));
  }

  /** This origin's installation secret, made and saved first when there is none. */
  async function installation(): Promise<string> {
    let all: Record<string, string>;
    try {
      all = await saved();
    } catch (e) {
      throw new SiteOriginAuthError({ code: 'auth', message: `SiteOrigin AI’s saved session could not be read, so nothing was sent. ${(e as Error).message}` });
    }
    const have = all[deps.origin];
    if (have) return have;
    const made = `sid_${randomBytes(32).toString('base64url')}`;
    await write(deps.file, JSON.stringify({ installations: { ...all, [deps.origin]: made } }));
    return made;
  }

  async function issue(signal: AbortSignal): Promise<{ token: string; expiresAt: number }> {
    const secret = await installation();
    if (signal.aborted) throw aborted();
    const timeout = AbortSignal.timeout(ISSUE_TIMEOUT_MS);
    const res = await fetchImpl(`${deps.origin}/v1/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Device ${secret}` },
      body: '{}',
      signal: AbortSignal.any([signal, timeout]),
      redirect: 'error'
    }).catch((e: unknown) => {
      if (timeout.aborted && !signal.aborted) throw new SiteOriginAuthError({ code: 'network', message: 'SiteOrigin AI did not answer in time.' });
      throw e;
    });
    const text = await res.text().catch(() => '');
    if (signal.aborted) throw aborted();
    if (!res.ok) throw new SiteOriginAuthError(serviceFailure(res.status, safeJson(text), retryAfter(res.headers.get('retry-after'), now())));
    const body = safeJson(text);
    const token = isRecord(body) ? body.access_token : undefined;
    const life = isRecord(body) ? body.expires_in : undefined;
    if (!isRecord(body) || typeof token !== 'string' || !TOKEN.test(token) || body.token_type !== 'Bearer' || typeof life !== 'number' || !(life > 0)) {
      throw new SiteOriginAuthError({ code: 'unknown', message: 'SiteOrigin AI sent a session that could not be read.' });
    }
    return { token, expiresAt: now() + Math.min(life * 1000, MAX_LIFETIME_MS) };
  }

  const auth: SiteOriginAuth = {
    async token(signal) {
      if (signal.aborted) throw aborted();
      if (bearer && bearer.expiresAt - now() > RENEW_BEFORE_MS) return bearer.token;
      if (!pending) {
        const abort = new AbortController();
        const at = epoch;
        const promise: Promise<string> = issue(abort.signal).then((b) => {
          // Turned off meanwhile, or abandoned: nobody keeps it.
          if (at !== epoch || abort.signal.aborted) throw aborted();
          bearer = b;
          return b.token;
        });
        const entry = { promise, abort, waiters: 0 };
        pending = entry;
        // Settled for everyone at once; a failure is each waiter's own to report.
        promise.then(
          () => undefined,
          () => undefined
        ).finally(() => {
          if (pending === entry) pending = null;
        });
      }
      const shared = pending;
      shared.waiters++;
      try {
        return await untilAborted(shared.promise, signal);
      } finally {
        // The last request waiting on it stopped waiting: nobody needs it, so it stops too.
        if (--shared.waiters === 0) shared.abort.abort();
      }
    },
    rejected(token) {
      if (bearer?.token === token) bearer = null;
    }
  };

  return {
    auth,
    /** AI features turned off (#3385): the session being issued stops, and the token in memory is forgotten. */
    reset() {
      epoch++;
      pending?.abort.abort();
      pending = null;
      bearer = null;
    },
    /**
     * The secrets this session holds, for a publication to be searched for (#1154): never shown or sent. Reading them
     * never makes a session. Rejects when the saved file can't be read, rather than passing as one with none.
     */
    async secrets(): Promise<string[]> {
      return [...Object.values(await saved()), ...(bearer ? [bearer.token] : [])];
    }
  };
}

export type SiteOriginSession = ReturnType<typeof createSiteOriginSession>;
