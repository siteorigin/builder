// The live publish check (#2638): publishes a fixture website to real hosts, which every other test stands in for with
// a fake (tests/e2e/publish.mjs). It costs real deployments, so it is never part of `npm run test:e2e` or CI: run it
// on purpose, with `npm run build` first and a token for each host to check in the environment:
//
//   SITEORIGIN_LIVE_VERCEL_TOKEN=… SITEORIGIN_LIVE_NETLIFY_TOKEN=… SITEORIGIN_LIVE_CLOUDFLARE_TOKEN=… node tests/e2e/publish-live.mjs
//
// SITEORIGIN_LIVE_CLOUDFLARE_SIGNIN=1 connects Cloudflare through the app's own browser sign-in instead (#2637): the
// static site signs in asking for Pages alone, and the full site asks the same connection for Workers too. The app's
// authorize page is opened in this computer's browser for a person to approve (each within the app's five minutes),
// and Cloudflare's sign-in must be switched on in the build. The Cloudflare token is then used only to delete what was
// made, so the app publishes with nothing but what the sign-in granted.
//
// SITEORIGIN_LIVE_NETLIFY_SIGNIN=1 does the same for Netlify (#3397): one sign-in, which has no scopes, serves both
// sites, and the Netlify token (of the same account) only deletes what was made. The app cannot revoke a Netlify
// sign-in: afterwards, remove SiteOrigin Builder from the account's authorized applications in Netlify.
//
// A host without a token is skipped. SITEORIGIN_LIVE_<HOST>_ACCOUNT picks the account (Vercel team ID, Netlify account
// ID, Cloudflare account ID) when a token reaches several; otherwise the first the app lists is used. Use a test
// account: the Cloudflare token needs Pages and Workers write access, and its account a workers.dev subdomain.
//
// For each host, the built app (headless) makes a project from the business starter with a permanent redirect and its
// own not-found heading, creates a new, uniquely named target and publishes the project to it as a static site; then
// adds an API endpoint that reads an environment variable, sets that variable on a second new target, and publishes it
// there as a full site. After each publish the live address is asked for a page, the not-found page, the redirect and
// (full site) the endpoint's answer, which must carry the variable's value; the page, a file and the endpoint must each
// carry the baseline security headers and, the fixture being hidden from search engines, X-Robots-Tag: noindex. Every target it created is deleted over the
// host's API whatever happened, and what could not be is printed at the end. Tokens are never printed: everything this
// script says goes through a redactor, and the app it launches gets none of the tokens in its environment.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { createProject, desktopCursor, desktopIntents, launch, scratch, step, withTimeout } from './harness.mjs';
import {
  LIVE_HOSTS,
  NETLIFY_NODE_MAJOR,
  checkLive,
  confirmedResult,
  deleteTarget,
  liveHosts,
  netlifyReaches,
  redactor,
  signsIn,
  targetName
} from './live-hosts.mjs';

const { run: hosts, skipped } = liveHosts(process.env);
const redact = redactor(hosts.map((h) => h.token));
for (const method of ['log', 'error', 'warn', 'info']) {
  const own = console[method].bind(console);
  console[method] = (...args) =>
    own(...args.map((a) => redact(typeof a === 'string' ? a : a instanceof Error ? a.message : JSON.stringify(a))));
}
// Playwright's own debug logging, set up as it is imported, would print the calls it makes, the token among them: any
// DEBUG at all (`*`, `pw*` and the like reach it too) or PWDEBUG is refused before a call is made. So is NODE_DEBUG,
// which would print the sign-in's address and the environment as the browser is opened.
if (hosts.length && (process.env.DEBUG || process.env.PWDEBUG || process.env.NODE_DEBUG)) {
  console.error('publish-live: DEBUG, PWDEBUG or NODE_DEBUG is set, and debug logging would print the tokens. Run it without.');
  process.exit(2);
}

for (const h of skipped) console.log(`${h.label}: skipped, no ${h.tokenVar} in the environment.`);

/** The variable the full site's endpoint reads, and where it answers. */
const VARIABLE = 'LIVE_PUBLISH_VALUE';
const ENDPOINT = '/api/live-publish';
const ENDPOINT_SOURCE = `import { json } from '@sveltejs/kit';
import { ${VARIABLE} } from '$app/env/private';

// The live publish check (tests/e2e/publish-live.mjs): the variable's value as the host gives it, and the Node.js the
// host runs this on.
export const prerender = false;

export const GET = () => json({ value: ${VARIABLE} ?? null, node: globalThis.process?.versions?.node ?? null }, { headers: { 'cache-control': 'no-store' } });
`;
/** How long one publish may take, build included. */
const PUBLISH_MS = 20 * 60_000;

/** Every target made, as it is deleted at the end of its publish: { host, mode, kind, accountId, siteId, siteName, result }. */
const targets = [];
/** What failed, by host and stage. */
const failures = [];
/** The publish under way, so an interrupt can call it off and still delete what was made. */
let active = null;
let stopping = false;
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
function onSignal(signal) {
  if (stopping) process.exit(130);
  stopping = true;
  console.log(`\n${signal}: stopping after the publish under way; the targets made are still deleted. Again to quit at once.`);
  const now = active;
  if (now) void now.win.evaluate((id) => window.builder.project.hostingCancel(id), now.id).catch(() => {});
}
for (const signal of SIGNALS) process.on(signal, onSignal);
/**
 * Playwright closes the app it launched and exits on the first Ctrl-C, before any target is deleted or the scratch
 * profile (with the token) removed: once the app is up, this script's handler is the only one, and it closes the app
 * itself after cleaning up.
 */
function ownSignals() {
  for (const signal of SIGNALS) for (const l of process.listeners(signal)) if (l !== onSignal) process.off(signal, l);
}

/** A fixed failure for `stage`, so nothing a call threw (which may quote its arguments) is printed. */
class StageError extends Error {}
const fail = (stage, said) => {
  throw new StageError(`${stage}: ${said}`);
};

/** Call the project API in the window; a call that throws is said as its stage alone. */
async function call(win, stage, method, ...args) {
  try {
    return await win.evaluate(([m, a]) => window.builder.project[m](...a), [method, args]);
  } catch {
    return fail(stage, 'the call to the app failed');
  }
}

async function apply(win, stage, operations) {
  const res = await call(win, stage, 'apply', { operations }, { label: 'Live publish check' });
  if (!res?.ok) fail(stage, res?.error?.message ?? 'refused');
}

/** The fixture: a permanent redirect from an old address to one of its pages, and a not-found heading of its own. */
async function makeFixture(win, run) {
  const snap = await call(win, 'fixture', 'snapshot');
  const page = snap.state.site.pageOrder.map((id) => snap.state.pages[id]).find((p) => p && p.route !== '/');
  if (!page) fail('fixture', 'the starter has no page but its home page');
  const notFound = `Nothing here (${run})`;
  // In that page's own head alone, so the redirect is known to land on it and not on another page.
  const moved = `Moved here (${run})`;
  await apply(win, 'fixture', [
    // Hidden from search engines, so every page and file is checked for X-Robots-Tag beside the baseline headers.
    {
      type: 'site.update',
      noindex: true,
      visitorText: { language: snap.state.site.language || 'en', text: { notFoundHeading: notFound } }
    },
    { type: 'page.update', pageId: page.id, description: moved },
    { type: 'redirect.add', from: '/old-live-check/', pageId: page.id }
  ]);
  return { notFound, redirect: { from: '/old-live-check/', to: page.route, marker: moved } };
}

/** The full site's endpoint, reading VARIABLE, which is declared for the website. */
async function addEndpoint(win) {
  try {
    await win.evaluate(() => window.builder.app.setSettings({ developerMode: true }));
  } catch {
    fail('endpoint', 'Developer mode could not be turned on');
  }
  const opening = (await call(win, 'endpoint', 'snapshot')).workspaceKey;
  const declared = await call(win, 'endpoint', 'changeEndpointVariable', { name: VARIABLE, declare: true }, opening);
  if (!declared.ok) fail('endpoint', declared.message);
  const made = await call(win, 'endpoint', 'createEndpoint', ENDPOINT, 'js', opening);
  if (!made.ok) fail('endpoint', made.message);
  const saved = await call(win, 'endpoint', 'saveEndpoint', made.endpoint.file, ENDPOINT_SOURCE, made.hash, opening);
  if (!saved.ok) fail('endpoint', saved.message);
}

/** What a host says when it refused to make a target: nothing was made. */
const DEFINITE = new Set(['invalid', 'auth-rejected', 'not-connected', 'unsupported-target', 'unavailable']);

/**
 * Find the target named `record.siteName` that a call to make it may have made, though it did not say so: asked a few
 * times, since a new target can take a moment to be listed. Not found, it is reported as perhaps left at the host.
 */
async function recover(win, host, record, code) {
  if (DEFINITE.has(code)) return;
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise((r) => setTimeout(r, 5_000));
    const listed = await call(win, 'recover', 'hostingListSites', host.provider).catch(() => null);
    const found = listed?.ok
      ? listed.sites.find((s) => s.name === record.siteName && s.kind === record.kind && s.accountId === record.accountId)
      : null;
    if (found) return void (record.siteId = found.id);
  }
  record.unsure = true;
}

/**
 * Sign in to `host` through the app, with what `request` asks for (Cloudflare's features, and a connection to upgrade;
 * nothing for Netlify): the authorize page the app hands the desktop is opened in this computer's browser for a person
 * to approve. Its address is never printed.
 */
async function signIn(app, win, host, request = {}) {
  const mark = await desktopCursor(app);
  const result = call(win, 'sign-in', 'hostingSignIn', host.provider, request);
  let opened = null;
  for (let i = 0; i < 60 && !opened; i++) {
    const intents = (await desktopIntents(app, mark)).filter((x) => x.kind === 'open-external' && x.target.startsWith(host.authorizeUrl));
    opened = intents[0]?.target ?? null;
    if (!opened) await new Promise((r) => setTimeout(r, 500));
  }
  if (!opened) {
    // The app's own answer says why: the sign-in switched off, its service out of reach, every port busy.
    const ended = await withTimeout(result, 5_000, 'The sign-in').catch(() => null);
    fail('sign-in', ended && !ended.ok ? `${ended.code}: ${ended.message}` : `the app opened no ${host.label} authorize page`);
  }
  const asked = new URL(opened).searchParams.get('scope');
  console.log(`${host.label}: approve the sign-in in your browser now${asked ? ` (asking for: ${asked})` : ''}`);
  execFile('open', [opened]);
  const done = await result;
  if (!done.ok) fail('sign-in', `${done.code}: ${done.message}`);
  return done;
}

/** Make a target for `mode`, publish the project to it, check it live, and delete it. */
async function publishTo(win, host, accountId, mode, expect) {
  step(`${host.label}: publish a ${mode} site`);
  const kind = host.kinds[mode];
  const record = {
    host: host.label,
    provider: host.provider,
    mode,
    kind,
    accountId,
    siteName: targetName(host.provider, mode),
    siteId: null,
    result: null
  };
  targets.push(record);
  console.log(`${host.label} ${mode}: creating ${kind} ${record.siteName}`);
  try {
    const made = await call(win, 'create', 'hostingCreateSite', host.provider, accountId, record.siteName, kind).catch(async (e) => {
      await recover(win, host, record, null);
      throw e;
    });
    if (!made.ok) {
      await recover(win, host, record, made.code);
      fail('create', `${made.code}: ${made.message}`);
    }
    Object.assign(record, { siteId: made.site.id, siteName: made.site.name, accountId: made.site.accountId });
    const bound = await call(win, 'bind', 'hostingSetBinding', {
      provider: host.provider,
      accountId: made.site.accountId,
      kind,
      siteId: made.site.id,
      siteName: made.site.name,
      mode
    });
    if (!bound.ok) fail('bind', `${bound.code}: ${bound.message}`);
    const bindingId = bound.binding.id;
    let value = null;
    if (mode === 'full') {
      value = `live-${randomBytes(12).toString('hex')}`;
      const set = await call(win, 'env', 'hostingSetEnv', { bindingId, name: VARIABLE, source: 'entered', value });
      if (!set.ok) fail('env', `${set.code}: ${set.message}`);
    }
    if (stopping) fail('publish', 'stopped before publishing');
    const id = `live-${mode}-${randomBytes(4).toString('hex')}`;
    active = { win, id };
    const t0 = Date.now();
    const publishing = call(win, 'publish', 'hostingPublish', { bindingId, mode, id });
    const published = await withTimeout(publishing, PUBLISH_MS, 'The publish').catch(async (e) => {
      if (e instanceof StageError) throw e;
      // Called off, and let to settle, so nothing it sent goes live after its target is deleted.
      await withTimeout(
        win.evaluate((i) => window.builder.project.hostingCancel(i), id),
        30_000,
        'Calling the publish off'
      ).catch(() => {});
      const settled = await withTimeout(publishing, 120_000, 'Calling the publish off').then(
        () => true,
        (e) => e instanceof StageError
      );
      // An upload still under way may yet make something at the host after the target is deleted.
      if (!settled) record.unsettled = true;
      return fail('publish', 'did not finish in time, and was called off');
    });
    active = null;
    const receipt = published.receipt;
    if (!receipt) fail('publish', `${published.code}: ${published.message}`);
    console.log(
      `${host.label} ${mode}: live at ${receipt.url} after ${Math.round((Date.now() - t0) / 1000)}s (deployment ${receipt.deployId})`
    );
    if (receipt.smoke)
      console.log(
        `${host.label} ${mode}: the app's own check at the host ${receipt.smoke.status}${receipt.smoke.checks
          .filter((c) => c.result === 'failed')
          .map((c) => `; ${c.kind} ${c.path ?? ''} answered ${c.answer}`)
          .join('')}`
      );
    if (!published.ok) failures.push(`${host.label} ${mode}: the app's check at the host: ${published.message}`);

    // A full site on Vercel serves its pages and files from Vercel's own rules, which carry none of the headers yet:
    // only what its server makes is checked there.
    const headers = { noindex: true, served: !(host.provider === 'vercel' && mode === 'full') };
    const checks = await checkLive(receipt.url, {
      pageMarker: expect.siteName,
      notFoundMarker: expect.notFound,
      redirect: expect.redirect,
      endpoint: value ? { path: ENDPOINT, value } : null,
      headers
    });
    for (const c of checks) {
      console.log(
        `${host.label} ${mode}: ${c.kind} ${c.path} ${c.result === 'passed' ? 'passed' : `FAILED, it answered ${c.answer}`}${c.node ? ` (Node.js ${c.node})` : ''}`
      );
      if (c.result !== 'passed') failures.push(`${host.label} ${mode}: ${c.kind} ${c.path} answered ${c.answer}`);
    }
    // Netlify runs a function on the runtime its upload names (netlify-build.ts, netlifyRuntime), not its own default.
    const ran = checks.find((c) => c.kind === 'endpoint' && c.result === 'passed');
    if (host.provider === 'netlify' && ran) {
      const major = Number(ran.node?.split('.')[0]);
      if (major !== NETLIFY_NODE_MAJOR)
        failures.push(
          `${host.label} ${mode}: the endpoint ran on Node.js ${ran.node ?? 'it did not name'}, not the nodejs${NETLIFY_NODE_MAJOR}.x its upload asked for`
        );
      else console.log(`${host.label} ${mode}: the endpoint ran on the Node.js ${NETLIFY_NODE_MAJOR} its upload asked for`);
    }
  } catch (e) {
    failures.push(`${host.label} ${mode}: ${e instanceof StageError ? e.message : 'failed'}`);
    console.error(`${host.label} ${mode}: ${e instanceof StageError ? e.message : 'failed'}`);
  } finally {
    active = null;
    if (record.siteId) {
      const done = await deleteTarget(record, host.token);
      const result = confirmedResult(host.provider, signsIn(host, process.env), done.result);
      record.result =
        result === 'failed'
          ? `not deleted (${done.answer})`
          : record.unsettled
            ? `${result}, but its publish never settled: check nothing was made after`
            : result;
      console.log(`${host.label} ${mode}: ${record.siteName} ${record.result}`);
    } else record.result = record.unsure ? 'may have been made, and was not found to delete' : 'never made';
  }
}

async function runHost(host) {
  const browser = signsIn(host, process.env);
  step(`${host.label}: a fixture project, connected ${browser ? 'through the browser' : 'with the token'}`);
  const { WORK, cleanup } = scratch(`publish-live-${host.provider}`);
  // The app is given none of the tokens: each reaches it only through the call that connects its host.
  const blank = Object.fromEntries(
    LIVE_HOSTS.flatMap((h) => [
      [h.tokenVar, ''],
      [h.accountVar, '']
    ])
  );
  let app = null;
  try {
    let win;
    try {
      // The built editor, never a dev server's (ELECTRON_RENDERER_URL), is the page the token is handed to.
      ({ app, win } = await launch(WORK, { ...blank, SITEORIGIN_HEADLESS: '1', SITEORIGIN_HEADED: '', ELECTRON_RENDERER_URL: '' }));
      ownSignals();
    } catch {
      fail('launch', 'the built app did not start (run npm run build first)');
    }
    const run = randomBytes(4).toString('hex');
    const siteName = `Live Check ${run}`;
    try {
      await createProject(win, { name: siteName, parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });
    } catch {
      fail('project', 'the fixture project could not be made');
    }
    const fixture = await makeFixture(win, run);
    // Cloudflare's sign-in has scopes, asked for as each site needs them; Netlify's has none.
    const scoped = browser && host.provider === 'cloudflare';
    if (browser) step(`${host.label}: sign in through the browser${scoped ? ' for a static site (Pages alone)' : ''}`);
    const connected = browser
      ? await signIn(app, win, host, scoped ? { features: ['pages'] } : {})
      : await call(win, 'connect', 'hostingConnect', host.provider, host.token);
    if (!connected.ok) fail('connect', `${connected.code}: ${connected.message}`);
    const accounts = connected.accounts;
    const account = host.account ? accounts.find((a) => a.id === host.account) : accounts[0];
    if (!account)
      fail('connect', host.account ? `the token does not reach the account named in ${host.accountVar}` : 'the token reaches no account');
    // Asked before anything is made: what was signed in to must be deletable with the token.
    if (browser && host.provider === 'netlify' && !(await netlifyReaches(host.token, account.id)))
      fail(
        'connect',
        `the token in ${host.tokenVar} does not reach the team signed in to (${account.id}), so nothing made there could be deleted`
      );
    console.log(
      `${host.label}: publishing in account ${account.name} (${account.id})${accounts.length > 1 && !host.account ? `, the first of ${accounts.length}: name another in ${host.accountVar}` : ''}`
    );
    const caps = connected.connection.capabilities.targets;

    for (const mode of ['static', 'full']) {
      if (stopping) break;
      const kind = host.kinds[mode];
      if (!caps[kind]?.modes.includes(mode)) {
        failures.push(`${host.label} ${mode}: the app cannot publish a ${mode} site to a ${kind}`);
        console.error(`${host.label} ${mode}: the app cannot publish a ${mode} site to a ${kind}`);
        continue;
      }
      if (mode === 'static') await apply(win, 'static', [{ type: 'site.update', deployTarget: 'static' }]);
      else {
        if (scoped) {
          step(`${host.label}: sign in again, asking the same connection for Workers too`);
          const upgraded = await signIn(app, win, host, { features: ['workers'], connectionId: connected.connectionId });
          if (!connected.connectionId || upgraded.connectionId !== connected.connectionId)
            failures.push(`${host.label}: the upgrade did not keep the connection it replaced`);
        }
        await addEndpoint(win);
        await apply(win, 'full', [{ type: 'site.update', deployTarget: 'node' }]);
      }
      await publishTo(win, host, account.id, mode, { siteName, ...fixture });
    }
  } catch (e) {
    failures.push(`${host.label}: ${e instanceof StageError ? e.message : 'failed'}`);
    console.error(`${host.label}: ${e instanceof StageError ? e.message : 'failed'}`);
  } finally {
    if (app) await app.close().catch(() => {});
    // Always: the scratch profile holds the token the app was given (userData/api-keys.json).
    cleanup();
  }
}

try {
  if (!hosts.length) console.log('\nNo host has a token: nothing was published.');
  for (const host of hosts) {
    if (stopping) break;
    await runHost(host);
  }
} catch (e) {
  failures.push(e instanceof StageError ? e.message : 'the check stopped');
} finally {
  if (targets.length) {
    step('targets created');
    for (const t of targets) console.log(`${t.host} ${t.mode}: ${t.kind} ${t.siteName} in ${t.accountId}: ${t.result ?? 'unknown'}`);
  }
  const left = targets.filter((t) => t.result !== 'deleted' && t.result !== 'gone' && t.result !== 'never made');
  if (left.length) {
    console.error('\nCould not delete (do it at the host):');
    for (const t of left)
      console.error(
        `  ${t.host} ${t.kind} ${t.siteName}${t.siteId && t.siteId !== t.siteName ? ` (${t.siteId})` : ''} in account ${t.accountId}: ${t.result}`
      );
  }
  if (stopping) failures.push('interrupted: not every publish ran');
  if (failures.length || left.length) {
    console.error(`\nLive publish check failed:\n${failures.map((f) => `  ${f}`).join('\n')}`);
    process.exitCode = 1;
  } else if (hosts.length) console.log(`\nLive publish check passed: ${hosts.map((h) => h.label).join(', ')}.`);
}
