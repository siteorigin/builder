/**
 * A full site's check at the host once it went live (#2524). Its build was checked before the upload (buildFromStaging),
 * but how the host routes requests to its static files and its server code shows only where it runs: so once the
 * provider confirms the deployment, a few requests go to it as a visitor's would. A page answers with its HTML; an
 * address the site does not have with its not-found page (HTTP 404), not with a page or an error; an old address kept
 * working with its permanent redirect to where it leads now; and one of the site's own endpoints with an answer of its
 * own. A fresh deployment can take a moment to be reachable (a new name's DNS, the host's propagation), so each request
 * is tried again within one time budget. What is kept of it (shared/hosting.ts, HostingSmoke) is the site's own
 * address and a fixed description of the answer: never the host's address, a header, or anything the host sent back.
 *
 * A site in Maintenance whose host answers it with HTTP 503 (#2617, shared/site-visibility.ts answersUnavailable) is
 * checked for that instead: its home page and an address it does not have each answer 503 with Retry-After and the
 * holding page, and nothing else is asked, since every address answers the same.
 *
 * A Password protected site (#2618) on a host that checks its password is checked as a visitor without it: its home
 * page, an address it does not have, and one of its endpoints each answer HTTP 401 with the lock page, which no cache
 * may keep and no search engine list.
 *
 * One left to the host's own protection (#2620, Vercel's or Netlify's, static or full) is asked the same addresses, and
 * each must be refused: the protection can be off, or leave the production address open. The hosts don't document what
 * their refusal looks like, so only HTTP 401, or Vercel's redirect to its own sign-in,
 * counts as one. Not a 403: a firewall rule can turn this check away while visitors get in.
 *
 * A static site on Netlify (#2815) has its page asked for alone (`pageOnly`), as a visitor would: a team's default
 * Project visibility can make the site private to the team, and the host then asks every visitor to sign in. Its other
 * answers (a missing address, an old one) are the host's own, and are not asked.
 *
 * A Node.js app on a web server (#3340) is asked first, privately, whether it runs the release just published
 * (web-server-release.ts): Passenger restarts an app at a request some time after it is asked to, so until then the
 * release before answers, and checked, would pass for the new one. Each request wakes it, and it is asked again within
 * a time of its own; once it answers as the new release, the rest is checked as for any full site. Until then nothing
 * else is asked, and what would have been is kept (`asks`), to be asked once the app is restarted and checked again.
 */
import { HOLDING_PAGE_CLASS, isHoldingWebsite } from '@generator/holding';
import { randomBytes } from 'node:crypto';
import type { EndpointFile } from '@shared/endpoints';
import type { HostingSmoke, HostingSmokeAsks, HostingSmokeCheck } from '@shared/hosting';
import { NODE_APP_RELEASE_HEADER } from '@shared/web-server-app';
import { routeUrl } from '@shared/routes';
import type { ProjectState } from '@shared/types';
import { basePath, nodeRedirectAnswer } from '@generator/index';
import { liveRedirects } from '@shared/redirects';
import { maintenanceAnswerProblem } from '../maintenance';
import { lockAnswerProblem } from '../password-gate';
import { signInAsked } from './host-sign-in';
import { releaseAsk, type AppRelease } from './web-server-release';
import { keptSmokeAsks } from './binding';
import { holdingMode, passwordProtected, PASSWORD_HOST_GUIDES, type PasswordHost } from '@shared/site-visibility';

export type SmokeOptions = SmokeCommon &
  (
    | {
        /** What visitors get: the published pages and the old addresses that lead to them. */
        live: ProjectState;
        /** The project's own endpoints, as the build had them (listEndpoints). */
        endpoints: readonly EndpointFile[];
        asks?: undefined;
      }
    | {
        /** What to ask, as a check kept it for a Node.js app that hadn't restarted (#3340), in place of `live`'s. */
        asks: HostingSmokeAsks;
        live?: undefined;
        endpoints?: undefined;
      }
  );

interface SmokeCommon {
  /** Where the provider says the deployment is served: only its origin is used, with the site's base path. */
  url: string;
  /** Whether the site is in Maintenance on a host that answers it with HTTP 503 (#2617). */
  unavailable?: boolean;
  /** Whether the site is Password protected on a host that checks its password (#2618): every address asks for it. */
  locked?: boolean;
  /** The host whose own protection is to refuse a Password protected site's visitors (#2620). */
  hostProtected?: PasswordHost;
  /** Only the page is asked for (#2815): a static site whose host answers everything else itself. */
  pageOnly?: boolean;
  /** Ends the check: what has not finished is `interrupted`. */
  signal: AbortSignal;
  fetch?: typeof fetch;
  /** How long the whole check may keep trying, how long one request may take, and the waits between tries. */
  budgetMs?: number;
  attemptMs?: number;
  backoffMs?: readonly number[];
  /** The release a Node.js app on a web server is to answer as (#3340): asked first, and nothing else until it does. */
  release?: AppRelease;
  /** How long the app is given to answer as that release, before the rest of the check has its own budget. */
  releaseBudgetMs?: number;
}

export const SMOKE_BUDGET_MS = 30_000;
/** How long a Node.js app is given to answer as the release just published (#3340): Passenger restarts it at a request. */
export const RELEASE_BUDGET_MS = 30_000;
const ATTEMPT_MS = 5_000;
/** The least a request asked again is given, however little of the budget is left. */
const MIN_RETRY_MS = 1_000;
/** The longest address a receipt keeps (binding.ts): a longer one is checked, and kept without its address. */
const MAX_KEPT_PATH = 2048;
const BACKOFF_MS = [1_000, 2_000, 4_000];

/** One answer, as the check reads it: passed, or what it was instead. */
type Verdict = { ok: true } | { ok: false; answer: string };

/** A wait that ends early, saying so, when `signal` calls the check off. */
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<boolean>((done) => {
    if (signal.aborted) return done(false);
    const end = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', end);
      done(!signal.aborted);
    };
    const timer = setTimeout(end, ms);
    signal.addEventListener('abort', end, { once: true });
  });

/** The endpoint a visitor's GET reaches at a fixed address (no parameter in its route), or none. */
const askableEndpoint = (endpoints: readonly EndpointFile[]) =>
  endpoints.find((e) => !/[[\]()]/.test(e.route) && (e.methods.includes('GET') || e.methods.includes('fallback')));

/** Whether `location`, as a reply to `asked`, is `expected` (each read against the address asked for). */
const sameAddress = (location: string | null, expected: string, asked: string) => {
  if (location === null) return false;
  try {
    return new URL(location, asked).href === new URL(expected, asked).href;
  } catch {
    return false;
  }
};

/** What the check asks of the site, besides its release: the addresses, and how the site answers there. */
interface SmokePlan extends HostingSmokeAsks {
  /** Password protected on a host that checks its password (#2618). */
  locked: boolean;
  /** Left to the host's own protection (#2620). */
  behindHost?: PasswordHost;
}

/** What the check asks of `live` as it went live, with its `endpoints`. */
function smokePlan(
  live: ProjectState,
  endpoints: readonly EndpointFile[],
  opts: Pick<SmokeCommon, 'unavailable' | 'locked' | 'hostProtected'>
): SmokePlan {
  const mount = basePath(live);
  // The home page (or the first the site has), as a visitor opens it.
  const pages = live.site.pageOrder.filter((id) => Object.hasOwn(live.pages, id)).map((id) => live.pages[id].route);
  const home = pages.includes('/') ? '/' : pages[0];
  // A held site (Coming soon or Maintenance, #2616) answers there with its holding page, not the whole site's Home.
  const held = isHoldingWebsite(live);
  // In Maintenance on a host that says so (#2617), every address answers HTTP 503 with Retry-After and the holding page.
  const unavailable = held && opts.unavailable === true && holdingMode(live.site) === 'maintenance';
  // Password protected on a host that checks it (#2618): a visitor without the password gets the lock page everywhere.
  const locked = !held && opts.locked === true && passwordProtected(live.site);
  // Left to the host's own protection (#2620): refused by the host, whatever the address.
  const behindHost = !held && passwordProtected(live.site) ? opts.hostProtected : undefined;
  // The first old address that sends visitors on for good, answered by the site's server code with where it leads now.
  // Behind the password, an old address answers with the lock page like any other: there is no redirect to see.
  const redirect = unavailable || locked || behindHost ? undefined : liveRedirects(live).find((r) => !r.temporary);
  // In Maintenance, every address answers the same: no endpoint is asked.
  const endpoint = unavailable ? undefined : askableEndpoint(endpoints);
  return {
    mount,
    ...(home !== undefined ? { page: mount + routeUrl(home) } : {}),
    ...(held ? { held: true as const } : {}),
    ...(unavailable ? { unavailable: true as const } : {}),
    ...(redirect ? { redirect: { path: mount + routeUrl(redirect.from), to: nodeRedirectAnswer(live, redirect, '') } } : {}),
    ...(endpoint ? { endpoint: mount + routeUrl(endpoint.route) } : {}),
    locked,
    ...(behindHost ? { behindHost } : {})
  };
}

/**
 * What the check asks of `live` besides its release, as a receipt keeps it for a Node.js app that hasn't restarted yet
 * (#3340): kept before the app is asked, so a project closed while it restarts can still have it checked. Null when it
 * can't be kept.
 */
export function smokeAsks(
  live: ProjectState,
  endpoints: readonly EndpointFile[],
  opts: Pick<SmokeCommon, 'unavailable' | 'locked' | 'hostProtected'>
): HostingSmokeAsks | null {
  const { locked: _locked, behindHost: _behindHost, ...asks } = smokePlan(live, endpoints, opts);
  return keptSmokeAsks(asks);
}

/** Check the full site live at `opts.url`. Never throws: a request that fails is a check that failed. */
export async function smokeCheck(opts: SmokeOptions): Promise<HostingSmoke> {
  const get = opts.fetch ?? ((input, init) => fetch(input, init));
  const attemptMs = opts.attemptMs ?? ATTEMPT_MS;
  const backoff = opts.backoffMs ?? BACKOFF_MS;
  // Set once the release is answered for (or at once without one): the rest of the check has a budget of its own.
  let deadline = Date.now() + (opts.budgetMs ?? SMOKE_BUDGET_MS);
  // Each kind of request is asked once with its whole time, however much of the budget the ones before it spent, so a
  // slow host never fails an endpoint for a page's sake; one asked again ends by the deadline. The whole check takes
  // the budget and one attempt for each request after it at most.
  const timeout = (first: boolean, until = deadline) =>
    AbortSignal.any([signal, AbortSignal.timeout(first ? attemptMs : Math.min(attemptMs, Math.max(MIN_RETRY_MS, until - Date.now())))]);
  const kept = (path: string) => (path.length <= MAX_KEPT_PATH ? { path } : {});
  const { signal } = opts;
  const origin = new URL(opts.url).origin;
  // A kept check asks what it kept: no lock or host protection is checked on a web server, the only place one is kept.
  const plan: SmokePlan = opts.asks ? { ...opts.asks, locked: false } : smokePlan(opts.live, opts.endpoints, opts);
  const { mount } = plan;
  const checks: HostingSmokeCheck[] = [];
  let interrupted = false;

  /** Ask for `path` until `read` passes it, the budget runs out (it is asked at least once), or the check is called off. */
  const probe = async (kind: HostingSmokeCheck['kind'], path: string, read: (res: Response, asked: string) => Promise<Verdict>) => {
    const asked = origin + path;
    let last = 'no answer';
    for (let attempt = 0; ; attempt++) {
      if (signal.aborted) break;
      try {
        const res = await get(asked, { redirect: 'manual', headers: { 'cache-control': 'no-cache' }, signal: timeout(attempt === 0) });
        try {
          const verdict = await read(res, asked);
          if (verdict.ok) return void checks.push({ kind, result: 'passed', ...kept(path) });
          last = verdict.answer;
        } finally {
          // Not waited for: a body that never ends its cancelling must not hold the check up.
          void res.body?.cancel().catch(() => undefined);
        }
      } catch {
        if (signal.aborted) break;
        last = 'no answer';
      }
      const wait = backoff[Math.min(attempt, backoff.length - 1)] ?? 0;
      if (Date.now() + wait >= deadline || !(await pause(wait, signal))) break;
    }
    if (signal.aborted) interrupted = true;
    else checks.push({ kind, result: 'failed', ...kept(path), answer: last });
  };
  const status = (res: Response) => `HTTP ${res.status}`;

  // A Node.js app on a web server (#3340): whether it runs the release just published, asked at its own address until
  // it says so or its time runs out. Every request is the app's to answer, so one asked as the app restarts may not be.
  if (opts.release) {
    const release = opts.release;
    const path = `${mount}/`;
    const until = Date.now() + (opts.releaseBudgetMs ?? RELEASE_BUDGET_MS);
    let last = 'no answer';
    let answered = false;
    for (let attempt = 0; ; attempt++) {
      if (signal.aborted) break;
      const ask = releaseAsk(release);
      try {
        const res = await get(origin + path, {
          method: 'OPTIONS',
          redirect: 'manual',
          headers: { [NODE_APP_RELEASE_HEADER]: ask.header, 'cache-control': 'no-cache' },
          signal: timeout(attempt === 0, until)
        });
        // Not waited for: only the header is read.
        void res.body?.cancel().catch(() => undefined);
        const said = ask.answer(res.headers.get(NODE_APP_RELEASE_HEADER));
        if (said === 'same') {
          answered = true;
          break;
        }
        last = said === 'different' ? PREVIOUS_RELEASE : status(res);
      } catch {
        if (signal.aborted) break;
        last = 'no answer';
      }
      // Asked once more as its time runs out, rather than leaving the end of it unasked.
      const left = until - Date.now();
      if (left <= 0 || !(await pause(Math.min(backoff[Math.min(attempt, backoff.length - 1)] ?? 0, left), signal))) break;
    }
    // What would have been asked, kept to ask once the app is restarted and answers as this release.
    const { locked: _locked, behindHost: _behindHost, ...plainPlan } = plan;
    const asks = keptSmokeAsks(plainPlan);
    const asked = asks ? { asks } : {};
    if (signal.aborted) return { status: 'interrupted', checks, ...asked };
    if (!answered) return { status: 'failed', checks: [{ kind: 'release', result: 'failed', ...kept(path), answer: last }], ...asked };
    checks.push({ kind: 'release', result: 'passed', ...kept(path) });
    deadline = Date.now() + (opts.budgetMs ?? SMOKE_BUDGET_MS);
  }

  const { held, locked, behindHost } = plan;
  const unavailable = plan.unavailable === true;
  const maintenance = async (res: Response): Promise<Verdict> => {
    const problem = await maintenanceAnswerProblem(res, () => res.text());
    return problem ? { ok: false, answer: problem } : { ok: true };
  };
  const lock = async (res: Response): Promise<Verdict> => {
    const problem = await lockAnswerProblem(res, () => res.text());
    return problem ? { ok: false, answer: problem } : { ok: true };
  };
  const refused = (res: Response, asked: string): Verdict =>
    hostRefused(res, asked, behindHost!) ? { ok: true } : { ok: false, answer: status(res) };
  const page = async (res: Response): Promise<Verdict> => {
    if (res.status !== 200) return { ok: false, answer: status(res) };
    if (!/\btext\/html\b/i.test(res.headers.get('content-type') ?? '')) return { ok: false, answer: 'HTTP 200 without a page' };
    if (held && !new RegExp(`class="[^"]*\\b${HOLDING_PAGE_CLASS}\\b`).test(await res.text())) return { ok: false, answer: NOT_HOLDING };
    return { ok: true };
  };
  if (plan.page !== undefined)
    await probe('page', plan.page, async (res, asked) => {
      if (behindHost) return refused(res, asked);
      if (unavailable) return maintenance(res);
      if (locked) return lock(res);
      if (signInAsked(res, asked)) return { ok: false, answer: SIGN_IN };
      if (!opts.pageOnly) return page(res);
      // A static site's Home may send visitors on within the site (its own _redirects): they are followed there, a few
      // moves at most, as a visitor's browser would, and a sign-in asked on the way is still one (#2815).
      let at = res;
      let from = asked;
      try {
        for (let hop = 0; hop < MAX_PAGE_MOVES && at.status >= 300 && at.status < 400; hop++) {
          const to = at.headers.get('location');
          const next = to ? sameOrigin(to, from, origin) : null;
          if (!next) break;
          if (at !== res) void at.body?.cancel().catch(() => undefined);
          at = await get(next, { redirect: 'manual', headers: { 'cache-control': 'no-cache' }, signal: timeout(false) });
          from = next;
          if (signInAsked(at, from)) return { ok: false, answer: SIGN_IN };
        }
        return await page(at);
      } finally {
        if (at !== res) void at.body?.cancel().catch(() => undefined);
      }
    });
  else checks.push({ kind: 'page', result: 'skipped' });
  if (opts.pageOnly)
    return { status: interrupted ? 'interrupted' : checks.some((c) => c.result === 'failed') ? 'failed' : 'passed', checks };

  // An address no site has, so neither a page nor the server code may answer it with anything but its not-found page.
  if (!interrupted)
    await probe('not-found', `${mount}/siteorigin-check-${randomBytes(6).toString('hex')}/`, async (res, asked) =>
      behindHost
        ? refused(res, asked)
        : unavailable
          ? maintenance(res)
          : locked
            ? lock(res)
            : res.status === 404
              ? { ok: true }
              : { ok: false, answer: status(res) }
    );

  // The first old address that sends visitors on for good, answered by the site's server code with where it leads now.
  const { redirect } = plan;
  if (interrupted) {
    // Nothing more is asked.
  } else if (redirect)
    await probe('redirect', redirect.path, async (res, asked) => {
      if (res.status === 301 || res.status === 308)
        return sameAddress(res.headers.get('location'), redirect.to, asked) ? { ok: true } : { ok: false, answer: 'a redirect elsewhere' };
      return { ok: false, answer: res.status === 302 || res.status === 307 ? 'a temporary redirect' : status(res) };
    });
  else checks.push({ kind: 'redirect', result: 'skipped' });

  // One of the site's own endpoints: any answer of its own (one that refuses the request without what it needs too),
  // not the host's missing page, a method it does not route, or a server error. One move to its address with or
  // without the trailing slash, as a route's trailingSlash option has it, is followed.
  const { endpoint } = plan;
  if (interrupted) {
    // Nothing more is asked.
  } else if (endpoint) {
    const path = endpoint;
    const answered = (res: Response): Verdict =>
      res.status < 300 || (res.status >= 400 && res.status < 500 && ![404, 405, 429].includes(res.status))
        ? { ok: true }
        : { ok: false, answer: status(res) };
    await probe('endpoint', path, async (res, asked) => {
      if (behindHost) return refused(res, asked);
      // Behind the password, the endpoint is never reached: the lock page answers for it.
      if (locked) return lock(res);
      if (res.status < 300 || res.status >= 400) return answered(res);
      const to = res.headers.get('location');
      const slashed = path.endsWith('/') ? path.slice(0, -1) : `${path}/`;
      if (!sameAddress(to, origin + slashed, asked)) return { ok: false, answer: 'a redirect elsewhere' };
      const again = await get(origin + slashed, { redirect: 'manual', headers: { 'cache-control': 'no-cache' }, signal: timeout(false) });
      void again.body?.cancel().catch(() => undefined);
      return answered(again);
    });
  } else checks.push({ kind: 'endpoint', result: 'skipped' });

  return { status: interrupted ? 'interrupted' : checks.some((c) => c.result === 'failed') ? 'failed' : 'passed', checks };
}

/** Whether `res` is the host turning a visitor away: nothing of the site's is in it. */
function hostRefused(res: Response, asked: string, host: PasswordHost): boolean {
  if (res.status === 401) return true;
  const to = res.headers.get('location');
  if (host !== 'vercel' || res.status < 300 || res.status >= 400 || !to) return false;
  try {
    const url = new URL(to, asked);
    return url.protocol === 'https:' && url.hostname === 'vercel.com' && /^\/(sso-api|sso|login)(\/|$)/.test(url.pathname);
  } catch {
    return false;
  }
}

/** The most moves within the site a static site's Home is followed through (#2815). */
const MAX_PAGE_MOVES = 3;

/** `location`, as a reply to `asked`, when it is an address at `origin`; else null. */
function sameOrigin(location: string, asked: string, origin: string): string | null {
  try {
    const url = new URL(location, asked);
    return url.origin === origin ? url.href : null;
  } catch {
    return null;
  }
}

/** What a check answered that asked for a sign-in to the host (#2815). */
const SIGN_IN = 'a sign-in to the host';

/** What a held site's Home answered when it was a page, but not the holding page (#2616). */
const NOT_HOLDING = 'another page';

/** What a Node.js app answered that runs another release than the one just published (#3340). */
const PREVIOUS_RELEASE = 'the previous version';

/**
 * What a Node.js app's failed release check says (#3340): the upload finished, but the app answering isn't the one it
 * put there, from what it answered last. An app that still runs the previous version once the check's time is up has
 * outlasted both the restart the publish asked for and the startup file's own leaving (#3382, server-build.ts), as a
 * LiteSpeed worker started before either can: Stop app then Start app in Setup Node.js App replaces it, where its
 * Restart may not.
 */
function releaseMessage(answer?: string): string {
  if (answer === PREVIOUS_RELEASE)
    return 'The upload finished, but the app still runs the previous version, so visitors don’t get the new one. In cPanel’s Setup Node.js App, choose Stop app, then Start app straight after it (the site is down between the two), then choose Restart app and check again.';
  if (!answer || answer === 'no answer')
    return 'The upload finished, but the app didn’t answer when checked, so it may not have restarted yet, or may not start. Restart the app and check again. If it still doesn’t answer, its log in the app’s folder (stderr.log) says why.';
  return `The upload finished, but the app didn’t answer as the new version when checked (it answered ${answer}), so it may not have restarted yet. Restart the app and check again. If it answers the same way once restarted, something in front of the app, such as a proxy or the host’s own protection, may be answering for it.`;
}

/** A Node.js app's check closed before the app answered as the release just published (#3340): kept to ask again. */
const RELEASE_UNCHECKED =
  'The project was closed before the app was checked, so it isn’t known whether it runs the new version yet. Restart the app and check again.';

/** What Maintenance answers with on a host that says so (#2617). */
const MAINTENANCE_ANSWER = 'HTTP 503 with Retry-After and the holding page';
/** What a Password protected site answers a visitor without its password with (#2618). */
const LOCK_ANSWER = 'HTTP 401 and the lock page';

/**
 * What a check that did not pass says: the deployment is live, and what did not answer as it should. `unavailable` and
 * `locked` as the check was given them (SmokeOptions), and `host` the host's name.
 */
export function smokeMessage(
  smoke: HostingSmoke,
  unavailable = false,
  locked = false,
  hostProtected?: PasswordHost,
  host = 'the host'
): string {
  // A page by the name a visitor knows it: the home page, not its address, "/".
  const page = (path?: string) => (!path || path === '/' ? 'the home page' : path);
  if (smoke.status === 'interrupted' && smoke.asks && !smoke.checks.some((c) => c.kind === 'release' && c.result === 'passed'))
    return RELEASE_UNCHECKED;
  if (smoke.status === 'interrupted')
    return `The project was closed before the live site could be checked at ${host}. ${hostProtected ? 'It may be open to anyone: open it in a private window and check that it asks for the password.' : 'Open the live site to check it.'}`;
  const failed = smoke.checks.filter((c) => c.result === 'failed');
  // A Node.js app that didn't answer as the release just published (#3340): nothing else was asked of it.
  const release = failed.find((c) => c.kind === 'release');
  if (release) return releaseMessage(release.answer);
  if (hostProtected) {
    const { label } = PASSWORD_HOST_GUIDES[hostProtected];
    // An answer other than a refusal: visitors got something without a password. None at all: nothing is known.
    const open = failed.filter((c) => c.answer !== 'no answer');
    return open.length
      ? `It may be open to anyone. Asked without a password, ${open.map((c) => `${page(c.path)} answered ${c.answer}`).join('; ')}. Turn on ${label}’s protection for the live address now, then publish again to check it.`
      : `It didn’t answer when checked, so whether ${label} asks for a password there isn’t known. Open it in a private window and check that it does.`;
  }
  // Asked to sign in to the host (#2815): the site is private to the host's team, or behind its protection.
  if (!unavailable && !locked && failed.some((c) => c.answer === SIGN_IN))
    return host === 'Netlify'
      ? 'Visitors can’t see it: Netlify asks them to sign in instead of showing the website. The site is most likely private to your Netlify team. Make it public at Netlify, in the site’s Who can see it settings (Project visibility), then publish again.'
      : `Visitors can’t see it: ${host} asks them to sign in instead of showing the website. Turn off ${host}’s protection for the live address in the site’s settings there, then publish again.`;
  // What came back, said plainly: nothing at all, or the host's answer.
  const answered = (answer?: string) => (answer === 'no answer' ? 'didn’t answer' : `answered ${answer}`);
  const said = failed.map((c) => {
    switch (c.kind) {
      case 'page':
        if (unavailable) return `${page(c.path)} ${answered(c.answer)} instead of ${MAINTENANCE_ANSWER}`;
        if (locked) return `${page(c.path)} ${answered(c.answer)} instead of ${LOCK_ANSWER}`;
        if (c.answer === NOT_HOLDING) return `${page(c.path)} showed another page instead of the holding page`;
        return c.answer === 'no answer' ? `${page(c.path)} didn’t load` : `${page(c.path)} didn’t load (${c.answer})`;
      case 'not-found':
        if (unavailable) return `an address the site doesn’t have ${answered(c.answer)} instead of ${MAINTENANCE_ANSWER}`;
        if (locked) return `an address the site doesn’t have ${answered(c.answer)} instead of ${LOCK_ANSWER}`;
        return `an address the site doesn’t have ${answered(c.answer)} instead of its not-found page (HTTP 404)`;
      case 'redirect':
        return `the old address ${c.path ?? ''}${c.path ? ' ' : ''}${answered(c.answer)} instead of a permanent redirect to where it leads now`;
      default:
        return `the API endpoint${c.path ? ` at ${c.path}` : ''} ${answered(c.answer)}${locked ? ` instead of ${LOCK_ANSWER}` : ''}`;
    }
  });
  const first = said.join('; ');
  return `${first.charAt(0).toUpperCase()}${first.slice(1)} during the check. Open the live site. If it still isn’t right, check it at ${host}, then publish again.`;
}
