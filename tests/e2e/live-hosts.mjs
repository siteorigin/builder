// What tests/e2e/publish-live.mjs needs that is not the app (#2638): which hosts have a token in the environment, the
// name of each target it makes, keeping the tokens out of everything it prints, deleting what it made over each host's
// own API, and asking the live website for a page, its not-found page, a permanent redirect and an endpoint's answer.
// No Electron and no app imports, so tests/unit/live-hosts.test.ts covers it offline with a fake fetch.
import { randomBytes } from 'node:crypto';

/** Each host the live check can publish to: where its token is read from, and the kind of target each way of publishing takes. */
export const LIVE_HOSTS = [
  { provider: 'vercel', label: 'Vercel', tokenVar: 'SITEORIGIN_LIVE_VERCEL_TOKEN', accountVar: 'SITEORIGIN_LIVE_VERCEL_ACCOUNT', kinds: { static: 'site', full: 'site' } },
  { provider: 'netlify', label: 'Netlify', tokenVar: 'SITEORIGIN_LIVE_NETLIFY_TOKEN', accountVar: 'SITEORIGIN_LIVE_NETLIFY_ACCOUNT', kinds: { static: 'site', full: 'site' } },
  { provider: 'cloudflare', label: 'Cloudflare', tokenVar: 'SITEORIGIN_LIVE_CLOUDFLARE_TOKEN', accountVar: 'SITEORIGIN_LIVE_CLOUDFLARE_ACCOUNT', kinds: { static: 'pages', full: 'worker' } }
];

/** Every token variable, so the app the check launches is given none of them. */
export const LIVE_TOKEN_VARS = LIVE_HOSTS.map((h) => h.tokenVar);

/** The hosts `env` has a token for (`token`, and `account` when one is named), and the ones it has none for. */
export function liveHosts(env) {
  const run = [];
  const skipped = [];
  for (const host of LIVE_HOSTS) {
    const token = (env[host.tokenVar] ?? '').trim();
    if (token) run.push({ ...host, token, account: (env[host.accountVar] ?? '').trim() || null });
    else skipped.push(host);
  }
  return { run, skipped };
}

/**
 * A new target's name: lower-case letters, digits and hyphens, starting and ending with one of the first two, and at
 * most 58 characters, which every host takes (Cloudflare Pages' limit is the shortest). Random, so two runs never meet.
 */
export function targetName(provider, mode, random = randomBytes(5).toString('hex')) {
  const name = `so-live-${provider}-${mode}-${random}`.toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,56}[a-z0-9])?$/.test(name)) throw new Error(`Not a name every host takes: ${name}`);
  return name;
}

/** A function that replaces each of `secrets` (and its URL-encoded form) in a text with [token]. */
export function redactor(secrets) {
  const all = [...new Set(secrets.filter((s) => typeof s === 'string' && s.length >= 4).flatMap((s) => [s, encodeURIComponent(s)]))].sort((a, b) => b.length - a.length);
  return (text) => {
    let out = String(text);
    for (const s of all) out = out.split(s).join('[token]');
    return out;
  };
}

/** The hosts' APIs, as the app's adapters call them (src/main/hosting: VERCEL_API, NETLIFY_API, CLOUDFLARE_API). */
export const API = {
  vercel: 'https://api.vercel.com',
  netlify: 'https://api.netlify.com/api/v1',
  cloudflare: 'https://api.cloudflare.com/client/v4'
};

const TIMEOUT_MS = 30_000;

/**
 * The query that puts a Vercel request in account `accountId`'s scope, as the adapter's scopeOf has it: a team's ID,
 * or nothing for the user's own scope (asked of /v2/user, since only the user's own ID stands for no team).
 */
export async function vercelScope(token, accountId, get = fetch) {
  if (accountId.startsWith('team_')) return `?teamId=${encodeURIComponent(accountId)}`;
  const res = await get(`${API.vercel}/v2/user`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Vercel answered HTTP ${res.status} when asked who the token belongs to`);
  const body = await res.json();
  const user = body?.user ?? body;
  return user?.id === accountId && !user?.defaultTeamId ? '' : `?teamId=${encodeURIComponent(accountId)}`;
}

/** The address that deletes `target` ({ provider, kind, accountId, siteId, siteName }), given Vercel's scope query. */
export function deleteUrl(target, vercelQuery = '') {
  const id = encodeURIComponent(target.siteId);
  switch (target.provider) {
    case 'vercel':
      return `${API.vercel}/v9/projects/${id}${vercelQuery}`;
    case 'netlify':
      return `${API.netlify}/sites/${id}`;
    case 'cloudflare': {
      const account = encodeURIComponent(target.accountId);
      // A Pages project's and a Worker's ID is its name (src/main/hosting/cloudflare.ts, cloudflare-workers.ts).
      const name = encodeURIComponent(target.siteName);
      if (target.kind === 'pages') return `${API.cloudflare}/accounts/${account}/pages/projects/${name}`;
      if (target.kind === 'worker') return `${API.cloudflare}/accounts/${account}/workers/scripts/${name}`;
      throw new Error(`Cloudflare has no target of kind ${target.kind}`);
    }
    default:
      throw new Error(`No host ${target.provider}`);
  }
}

/**
 * Delete `target` at its host. Resolves to `deleted`, `gone` (the host has no such target: it was never made, or is
 * deleted already) or `failed` with the host's status; never throws, and never says anything the host sent back.
 */
export async function deleteTarget(target, token, get = fetch) {
  try {
    const query = target.provider === 'vercel' ? await vercelScope(token, target.accountId, get) : '';
    const res = await get(deleteUrl(target, query), { method: 'DELETE', headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    void res.body?.cancel().catch(() => undefined);
    if (res.ok) return { result: 'deleted' };
    if (res.status === 404) return { result: 'gone' };
    return { result: 'failed', answer: `HTTP ${res.status}` };
  } catch (e) {
    return { result: 'failed', answer: e?.name === 'TimeoutError' ? 'no answer' : 'request failed' };
  }
}

// ---------------------------------------------------------------------------
// The live website, asked as a visitor would
// ---------------------------------------------------------------------------

/** How long a new deployment is given to be reachable (a new name's DNS, the host's propagation), and each request. */
export const PROBE = { budgetMs: 120_000, attemptMs: 10_000, backoffMs: [1_000, 2_000, 4_000] };

const html = (res) => /\btext\/html\b/i.test(res.headers.get('content-type') ?? '');
const trimSlash = (path) => (path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path);
/** Whether two of the site's addresses are the same page, with or without the trailing slash. */
const samePage = (a, b) => trimSlash(a) === trimSlash(b);

/** `location`, as a reply to `asked`, as an address on `origin`, or null when it leads anywhere else. */
function sameOrigin(location, asked) {
  if (!location) return null;
  try {
    const to = new URL(location, asked);
    return to.origin === new URL(asked).origin ? to : null;
  } catch {
    return null;
  }
}

/**
 * GET `url` without following redirects, except one move to the same address with or without its trailing slash (a
 * host's tidy addresses), which is followed. The body is read as text, up to 256 KB.
 */
async function visit(url, get, timeoutMs, accept) {
  const ask = async (u) => {
    const res = await get(u, { redirect: 'manual', headers: { accept, 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(timeoutMs) });
    const body = res.status >= 300 && res.status < 400 ? '' : (await res.text()).slice(0, 262_144);
    return { res, body, url: u };
  };
  const first = await ask(url);
  if (first.res.status < 300 || first.res.status >= 400) return first;
  const to = sameOrigin(first.res.headers.get('location'), url);
  if (to && samePage(to.pathname, new URL(url).pathname) && to.pathname !== new URL(url).pathname) return ask(to.href);
  return first;
}

/** Each check's reading of an answer: `ok`, or what the host answered instead (a fixed description, never its body). */
export const verdicts = {
  /** A page: HTTP 200 with HTML that has `marker` in it. */
  page: (marker) => ({ res, body }) => (res.status !== 200 ? `HTTP ${res.status}` : !html(res) ? 'HTTP 200 without a page' : !body.includes(marker) ? 'a page without the site in it' : 'ok'),
  /** The site's own not-found page: HTTP 404 with HTML that has `marker` (its heading) in it. */
  notFound: (marker) => ({ res, body }) => (res.status !== 404 ? `HTTP ${res.status}` : !html(res) ? 'HTTP 404 without a page' : !body.includes(marker) ? "the host's own not-found page" : 'ok'),
  /** An answer whose JSON has `value` as its `value`; `seen` is given the JSON that passed. */
  endpoint: (value, seen = () => {}) => ({ res, body }) => {
    if (res.status !== 200) return `HTTP ${res.status}`;
    let json;
    try {
      json = JSON.parse(body);
    } catch {
      return 'an answer that is not JSON';
    }
    if (json?.value !== value) return 'an answer without the variable';
    seen(json);
    return 'ok';
  }
};

/** A permanent redirect (301 or 308) on the same origin to `to`, which answers with a page. */
async function redirectVerdict(from, to, get, timeoutMs) {
  const first = await get(from, { redirect: 'manual', headers: { accept: 'text/html', 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(timeoutMs) });
  void first.body?.cancel().catch(() => undefined);
  if (first.status === 302 || first.status === 307) return 'a temporary redirect';
  if (first.status !== 301 && first.status !== 308) return first.status === 200 ? 'HTTP 200 (no redirect)' : `HTTP ${first.status}`;
  const lead = sameOrigin(first.headers.get('location'), from);
  if (!lead || !samePage(lead.pathname, to)) return 'a redirect elsewhere';
  const landed = await visit(lead.href, get, timeoutMs, 'text/html');
  return landed.res.status === 200 && html(landed.res) ? 'ok' : `a redirect to HTTP ${landed.res.status}`;
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Ask until `read` says ok or the shared deadline passes (asked at least once). Resolves to `passed`, or `failed` with
 * the last answer.
 */
async function probe(read, deadline, backoffMs) {
  let last = 'no answer';
  for (let attempt = 0; ; attempt++) {
    try {
      last = await read();
      if (last === 'ok') return { result: 'passed' };
    } catch {
      last = 'no answer';
    }
    const wait = backoffMs[Math.min(attempt, backoffMs.length - 1)] ?? 0;
    if (Date.now() + wait >= deadline) return { result: 'failed', answer: last };
    await pause(wait);
  }
}

/**
 * Check the website live at `base` (the address the host serves it at): its home page (with `pageMarker` in it), an
 * address it does not have (its not-found page, with `notFoundMarker`), the old address `redirect.from` (a permanent
 * redirect to `redirect.to`), and with `endpoint`, its answer carrying `endpoint.value`. One time budget covers every
 * check, since a new deployment is reachable a moment after the host confirms it.
 */
export async function checkLive(base, expect, { fetch: get = fetch, budgetMs = PROBE.budgetMs, attemptMs = PROBE.attemptMs, backoffMs = PROBE.backoffMs } = {}) {
  const origin = new URL(base).origin;
  const deadline = Date.now() + budgetMs;
  const checks = [];
  const run = async (kind, path, read) => checks.push({ kind, path, ...(await probe(read, deadline, backoffMs)) });
  const page = (path, accept, verdict) => async () => verdict(await visit(origin + path, get, attemptMs, accept));

  await run('page', '/', page('/', 'text/html', verdicts.page(expect.pageMarker)));
  const missing = `/siteorigin-live-${randomBytes(6).toString('hex')}/`;
  await run('not-found', missing, page(missing, 'text/html', verdicts.notFound(expect.notFoundMarker)));
  await run('redirect', expect.redirect.from, () => redirectVerdict(origin + expect.redirect.from, expect.redirect.to, get, attemptMs));
  if (expect.endpoint) {
    let answer = null;
    await run('endpoint', expect.endpoint.path, page(expect.endpoint.path, 'application/json', verdicts.endpoint(expect.endpoint.value, (json) => (answer = json))));
    // Which Node.js the host ran it on, when the endpoint says (Netlify's runtime selection, #2638): never the value.
    if (typeof answer?.node === 'string') checks.at(-1).node = answer.node.slice(0, 20);
  }
  return checks;
}
