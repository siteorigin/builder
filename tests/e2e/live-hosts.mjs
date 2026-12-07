// What tests/e2e/publish-live.mjs needs that is not the app (#2638): which hosts have a token in the environment, the
// name of each target it makes, keeping the tokens out of everything it prints, deleting what it made over each host's
// own API, and asking the live website for a page, its not-found page, a permanent redirect and an endpoint's answer.
// No Electron and no app imports, so tests/unit/live-hosts.test.ts covers it offline with a fake fetch.
import { randomBytes } from 'node:crypto';

/** Each host the live check can publish to: where its token is read from, and the kind of target each way of publishing takes. */
export const LIVE_HOSTS = [
  {
    provider: 'cloudflare',
    label: 'Cloudflare',
    tokenVar: 'SITEORIGIN_LIVE_CLOUDFLARE_TOKEN',
    accountVar: 'SITEORIGIN_LIVE_CLOUDFLARE_ACCOUNT',
    kinds: { static: 'pages', full: 'worker' },
    signInVar: 'SITEORIGIN_LIVE_CLOUDFLARE_SIGNIN',
    authorizeUrl: 'https://dash.cloudflare.com/oauth2/auth'
  },
  {
    provider: 'netlify',
    label: 'Netlify',
    tokenVar: 'SITEORIGIN_LIVE_NETLIFY_TOKEN',
    accountVar: 'SITEORIGIN_LIVE_NETLIFY_ACCOUNT',
    kinds: { static: 'site', full: 'site' },
    signInVar: 'SITEORIGIN_LIVE_NETLIFY_SIGNIN',
    authorizeUrl: 'https://app.netlify.com/authorize'
  },
  {
    provider: 'vercel',
    label: 'Vercel',
    tokenVar: 'SITEORIGIN_LIVE_VERCEL_TOKEN',
    accountVar: 'SITEORIGIN_LIVE_VERCEL_ACCOUNT',
    kinds: { static: 'site', full: 'site' }
  }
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

/** Whether `env` asks for `host` to be connected through the app's own browser sign-in rather than with its token. */
export const signsIn = (host, env) => !!host.signInVar && env[host.signInVar] === '1';

/**
 * What a deletion's `result` means for a target that was made. `gone` is taken at its word unless the app made it with a
 * Netlify sign-in and the token deletes it: Netlify may answer 404 to a token that is merely not allowed that site.
 */
export const confirmedResult = (provider, signedIn, result) =>
  provider === 'netlify' && signedIn && result === 'gone'
    ? 'not found with the cleanup token: check at the host that it is deleted'
    : result;

/**
 * A new target's name: lower-case letters, digits and hyphens, starting and ending with one of the first two, and at
 * most 58 characters, which every host takes (Cloudflare Pages' limit is the shortest). Random, so two runs never meet.
 */
export function targetName(provider, mode, random = randomBytes(5).toString('hex')) {
  const name = `so-live-${provider}-${mode}-${random}`.toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,56}[a-z0-9])?$/.test(name)) throw new Error(`Not a name every host takes: ${name}`);
  return name;
}

/**
 * A function that replaces each of `secrets` in a text with [token]: as it is, URL-encoded (either case of escape) and
 * escaped inside a JSON string, longest first so one token inside another never leaves a piece behind.
 */
export function redactor(secrets) {
  const forms = (s) => {
    const encoded = encodeURIComponent(s);
    return [s, encoded, encoded.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase()), JSON.stringify(s).slice(1, -1)];
  };
  const all = [...new Set(secrets.filter((s) => typeof s === 'string' && s.length >= 4).flatMap(forms))].sort(
    (a, b) => b.length - a.length
  );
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

/**
 * The Node.js major Netlify is asked to run a full site's function on when its config names none: netlifyRuntime's
 * default (src/main/hosting/netlify-build.ts), held equal to it by tests/unit/live-hosts.test.ts.
 */
export const NETLIFY_NODE_MAJOR = 24;

const TIMEOUT_MS = 30_000;
/** The most of an answer that is read: a page, a JSON document, an API's envelope. */
const MAX_BODY = 262_144;

/** Up to `max` bytes of `res`'s body as text, and whether it ended within them; the rest is never read. */
export async function readCapped(res, max = MAX_BODY) {
  if (!res.body) return { text: '', complete: true };
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { text: Buffer.concat(chunks).toString('utf8'), complete: true };
      chunks.push(value);
      size += value.byteLength;
      if (size > max) return { text: Buffer.concat(chunks).subarray(0, max).toString('utf8'), complete: false };
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

/** An answer's body, never waited for. */
const discard = (res) => void res.body?.cancel().catch(() => undefined);

/**
 * The query that puts a Vercel request in account `accountId`'s scope, as the adapter's scopeOf has it: a team's ID,
 * or nothing for the user's own scope (asked of /v2/user, since only the user's own ID stands for no team). Throws when
 * the user's own scope is gone (the account has a default team now), as the adapter refuses it.
 */
export async function vercelScope(token, accountId, get = fetch) {
  if (accountId.startsWith('team_')) return `?teamId=${encodeURIComponent(accountId)}`;
  const res = await get(`${API.vercel}/v2/user`, {
    headers: { authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (!res.ok) {
    discard(res);
    throw new Error(`HTTP ${res.status} for the token's user`);
  }
  let user;
  try {
    user = JSON.parse((await readCapped(res, 65_536)).text)?.user;
  } catch {
    user = null;
  }
  if (typeof user?.id !== 'string' || !user.id) throw new Error('no user for the token');
  if (user.id !== accountId) return `?teamId=${encodeURIComponent(accountId)}`;
  if (user.defaultTeamId) throw new Error('the personal account is gone');
  return '';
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
      const name = encodeURIComponent(target.siteId);
      if (target.kind === 'pages') return `${API.cloudflare}/accounts/${account}/pages/projects/${name}`;
      if (target.kind === 'worker') return `${API.cloudflare}/accounts/${account}/workers/scripts/${name}`;
      throw new Error(`Cloudflare has no target of kind ${target.kind}`);
    }
    default:
      throw new Error(`No host ${target.provider}`);
  }
}

/** Cloudflare's codes for a Pages project and for a Worker it does not have (as wrangler reads them). */
const CLOUDFLARE_MISSING = { pages: new Set([8000007]), worker: new Set([10007, 10090]) };

/** Cloudflare's answer: whether it had no body, whether its envelope says success, and the codes of its errors. */
async function envelope(res) {
  const { text, complete } = await readCapped(res, 65_536);
  if (complete && !text.trim()) return { empty: true, success: false, codes: [] };
  try {
    if (!complete) throw new Error('cut off');
    const body = JSON.parse(text);
    return { empty: false, success: body?.success === true, codes: Array.isArray(body?.errors) ? body.errors.map((e) => e?.code) : [] };
  } catch {
    return { empty: false, success: false, codes: [] };
  }
}

/**
 * Whether the Netlify `token` reaches the team `accountId`. A browser sign-in may reach a team the token does not (another
 * user, or a team's single sign-on), whose targets would then answer the deletion HTTP 404 and pass for gone. False too
 * when Netlify can't be asked; never throws, and never says anything it sent back.
 */
export async function netlifyReaches(token, accountId, get = fetch) {
  try {
    const res = await get(`${API.netlify}/accounts`, {
      headers: { authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (!res.ok) {
      discard(res);
      return false;
    }
    const list = await res.json();
    return Array.isArray(list) && list.some((a) => a?.id === accountId);
  } catch {
    return false;
  }
}

/**
 * Delete `target` at its host. Resolves to `deleted`, `gone` (the host says it has no such target: never made, or
 * deleted already) or `failed` with the host's status; never throws, and never says anything the host sent back.
 */
export async function deleteTarget(target, token, get = fetch) {
  try {
    const query = target.provider === 'vercel' ? await vercelScope(token, target.accountId, get) : '';
    const res = await get(deleteUrl(target, query), {
      method: 'DELETE',
      headers: { authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (target.provider === 'cloudflare') {
      // A Worker's deletion may answer with no body; anything else says success in its whole envelope.
      if (res.ok) {
        const said = await envelope(res);
        return said.success || (said.empty && target.kind === 'worker')
          ? { result: 'deleted' }
          : { result: 'failed', answer: `HTTP ${res.status} without success` };
      }
      if (res.status === 404)
        return (await envelope(res)).codes.some((c) => CLOUDFLARE_MISSING[target.kind]?.has(c))
          ? { result: 'gone' }
          : { result: 'failed', answer: 'HTTP 404' };
      discard(res);
      return { result: 'failed', answer: `HTTP ${res.status}` };
    }
    discard(res);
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
/** The least a request asked again is given, however little of the budget is left. */
const MIN_RETRY_MS = 1_000;

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const html = (res) => /\btext\/html\b/i.test(res.headers.get('content-type') ?? '');
const json = (res) => /\bapplication\/(?:[\w.+-]+\+)?json\b/i.test(res.headers.get('content-type') ?? '');
const trimSlash = (path) => (path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path);
/** Whether `to` is the address `path` (on its own, with no query or section), with or without the trailing slash. */
const isPage = (to, path) => trimSlash(to.pathname) === trimSlash(path) && !to.search && !to.hash;

/** `location`, as a reply to `asked`, as an address on the same origin (scheme included), or null. */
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
 * host's tidy addresses), which is followed. A page's body is read, up to MAX_BODY; a redirect's never is.
 */
async function visit(url, get, signal, accept) {
  const ask = async (u) => {
    const res = await get(u, { redirect: 'manual', headers: { accept, 'cache-control': 'no-cache' }, signal });
    if (REDIRECTS.has(res.status)) return (discard(res), { res, body: '', url: u });
    const { text, complete } = await readCapped(res);
    return { res, body: text, complete, url: u };
  };
  const first = await ask(url);
  if (!REDIRECTS.has(first.res.status)) return first;
  const asked = new URL(url);
  const to = sameOrigin(first.res.headers.get('location'), url);
  if (
    to &&
    to.pathname !== asked.pathname &&
    trimSlash(to.pathname) === trimSlash(asked.pathname) &&
    to.search === asked.search &&
    !to.hash
  )
    return ask(to.href);
  return first;
}

/** Each check's reading of an answer: `ok`, or what the host answered instead (a fixed description, never its body). */
export const verdicts = {
  /** A page: HTTP 200 with HTML that has `marker` in it. */
  page:
    (marker) =>
    ({ res, body }) =>
      res.status !== 200
        ? REDIRECTS.has(res.status)
          ? `HTTP ${res.status} (a redirect)`
          : `HTTP ${res.status}`
        : !html(res)
          ? 'HTTP 200 without a page'
          : !body.includes(marker)
            ? 'a page without its marker'
            : 'ok',
  /** The site's own not-found page: HTTP 404 with HTML that has `marker` (its heading) in it. */
  notFound:
    (marker) =>
    ({ res, body }) =>
      res.status !== 404
        ? `HTTP ${res.status}`
        : !html(res)
          ? 'HTTP 404 without a page'
          : !body.includes(marker)
            ? "the host's own not-found page"
            : 'ok',
  /** JSON whose `value` is `value`; `seen` is given the JSON that passed. */
  endpoint:
    (value, seen = () => {}) =>
    ({ res, body, complete }) => {
      if (res.status !== 200) return `HTTP ${res.status}`;
      if (!json(res)) return 'HTTP 200 without JSON';
      let parsed;
      try {
        if (complete === false) throw new Error('cut off');
        parsed = JSON.parse(body);
      } catch {
        return 'an answer that is not JSON';
      }
      if (parsed?.value !== value) return 'an answer without the variable';
      seen(parsed);
      return 'ok';
    }
};

/** A permanent redirect (301 or 308) on the same origin to `to`, which answers with a page that has `marker` in it. */
async function redirectVerdict(from, to, marker, get, signal) {
  const first = await get(from, { redirect: 'manual', headers: { accept: 'text/html', 'cache-control': 'no-cache' }, signal });
  discard(first);
  if (first.status === 302 || first.status === 307) return 'a temporary redirect';
  if (first.status !== 301 && first.status !== 308) return first.status === 200 ? 'HTTP 200 (no redirect)' : `HTTP ${first.status}`;
  const lead = sameOrigin(first.headers.get('location'), from);
  if (!lead || !isPage(lead, to)) return 'a redirect elsewhere';
  const landed = await visit(lead.href, get, signal, 'text/html');
  const said = verdicts.page(marker)(landed);
  return said === 'ok' ? 'ok' : `a redirect to ${said}`;
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Ask until `read` says ok or the shared deadline passes. Each check is asked once with a whole attempt's time, however
 * much of the budget the ones before it spent; one asked again ends by the deadline (as the app's own check does,
 * src/main/hosting/smoke.ts), and every request of one attempt shares its time. Resolves to `passed`, or `failed`
 * with the last answer.
 */
async function probe(read, deadline, attemptMs, backoffMs) {
  let last = 'no answer';
  for (let attempt = 0; ; attempt++) {
    const time = attempt === 0 ? attemptMs : Math.min(attemptMs, Math.max(MIN_RETRY_MS, deadline - Date.now()));
    try {
      last = await read(AbortSignal.timeout(time));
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
 * The headers every page and file of a published site carries (src/generator/host-redirects.ts,
 * BASELINE_SECURITY_HEADERS, which tests/unit/live-hosts.test.ts keeps this list equal to), and while the site is
 * hidden from search engines, `X-Robots-Tag: noindex` too.
 */
export const BASELINE_HEADERS = [
  ['X-Content-Type-Options', 'nosniff'],
  ['Referrer-Policy', 'strict-origin-when-cross-origin'],
  ['X-Frame-Options', 'SAMEORIGIN'],
  ['Permissions-Policy', 'camera=(), microphone=(), geolocation=()']
];
/** A file every site serves as it is, beside its pages: its web app manifest. */
export const SERVED_FILE = '/manifest.webmanifest';

/** Commas spaced one way, as hosts and browsers read a header whatever its spacing. */
const commas = (v) => v.trim().replace(/\s*,\s*/g, ', ');
/** Whether `got` is `value`, or `value` repeated (a host joins the same header from two of its rules with commas). */
const says = (got, value) => {
  const one = commas(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return got !== null && new RegExp(`^${one}(?:, ${one})*$`).test(commas(got));
};

/**
 * An answer of HTTP 200 with the baseline headers, and noindex among X-Robots-Tag's values with `noindex`; with
 * `notPage`, one that is no HTML page (a host may answer a missing file with a page). What is wrong is said by the
 * headers' names alone, never their values.
 */
const headersVerdict =
  (noindex, notPage = false) =>
  ({ res }) => {
    if (res.status !== 200) return `HTTP ${res.status}`;
    if (notPage && html(res)) return 'HTTP 200 with a page';
    const wrong = BASELINE_HEADERS.filter(([name, value]) => !says(res.headers.get(name), value)).map(([name]) => name);
    // A host may join the same header from two of its rules: "noindex, noindex" still says it.
    const robots = (res.headers.get('x-robots-tag') ?? '').split(',').map((v) => v.trim().toLowerCase());
    if (noindex && !robots.includes('noindex')) wrong.push('X-Robots-Tag');
    return wrong.length ? `without ${wrong.join(', ')}` : 'ok';
  };

/** A Node.js version as process.versions.node has it, or null: nothing else an endpoint says is kept. */
const nodeVersion = (v) => (typeof v === 'string' && /^v?\d{1,3}\.\d{1,4}\.\d{1,4}$/.test(v) ? v.replace(/^v/, '') : null);

/**
 * Check the website live at `base` (the address the host serves it at): its home page (with `pageMarker` in it), an
 * address it does not have (its not-found page, with `notFoundMarker`), the old address `redirect.from` (a permanent
 * redirect to `redirect.to`, a page with `redirect.marker`), and with `endpoint`, its JSON carrying `endpoint.value`
 * (and the Node.js version it ran on, kept as `node`). With `headers`, the home page, SERVED_FILE (unless
 * `headers.served` is false) and the endpoint each carry BASELINE_HEADERS, and `X-Robots-Tag: noindex` with
 * `headers.noindex` (#2956). One time budget covers every check, since a new deployment is reachable a moment after the
 * host confirms it.
 */
export async function checkLive(
  base,
  expect,
  { fetch: get = fetch, budgetMs = PROBE.budgetMs, attemptMs = PROBE.attemptMs, backoffMs = PROBE.backoffMs } = {}
) {
  const origin = new URL(base).origin;
  const deadline = Date.now() + budgetMs;
  const checks = [];
  const run = async (kind, path, read) => checks.push({ kind, path, ...(await probe(read, deadline, attemptMs, backoffMs)) });
  const page = (path, accept, verdict) => async (signal) => verdict(await visit(origin + path, get, signal, accept));

  await run('page', '/', page('/', 'text/html', verdicts.page(expect.pageMarker)));
  const missing = `/siteorigin-live-${randomBytes(6).toString('hex')}/`;
  await run('not-found', missing, page(missing, 'text/html', verdicts.notFound(expect.notFoundMarker)));
  await run('redirect', expect.redirect.from, (signal) =>
    redirectVerdict(origin + expect.redirect.from, expect.redirect.to, expect.redirect.marker, get, signal)
  );
  if (expect.endpoint) {
    let answer = null;
    await run(
      'endpoint',
      expect.endpoint.path,
      page(
        expect.endpoint.path,
        'application/json',
        verdicts.endpoint(expect.endpoint.value, (j) => (answer = j))
      )
    );
    const node = nodeVersion(answer?.node);
    if (node) checks.at(-1).node = node;
  }
  // The headers of a page and a file the host serves as they are (unless `served` is false), and of the endpoint's answer.
  if (expect.headers) {
    const paths = [...(expect.headers.served === false ? [] : ['/', SERVED_FILE]), ...(expect.endpoint ? [expect.endpoint.path] : [])];
    // Each asked for as its own check asks for it: the page as HTML, the manifest as itself, the endpoint as JSON.
    const accept = (path) =>
      path === '/' ? 'text/html' : path === SERVED_FILE ? 'application/manifest+json, application/json' : 'application/json';
    for (const path of paths) await run('headers', path, page(path, accept(path), headersVerdict(!!expect.headers.noindex, path !== '/')));
  }
  return checks;
}
