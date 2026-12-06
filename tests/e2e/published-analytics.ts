// Each analytics integration on a published website (#3608): a production build of a small site (the business
// starter's Home, About and Contact, Contact served as plain HTML with `csr = false`), made once for each service
// alone, with and without the consent banner, opened in headless Chromium with the service's real script answered
// from a local copy. What each service would record is read from the requests its own script sends.
//
//   npm run test:analytics            (npx tsx --tsconfig tsconfig.node.json tests/e2e/published-analytics.ts)
//   npm run test:analytics -- --refresh   fetches the services' scripts again
//
// It needs no app build: the site is generated from the catalogue as it stands and built with `vite build`, as an
// export builds it. Its tools are installed once (npm registry) into a folder under the OS temp folder. The services'
// scripts are fetched once into .tmp/analytics-scripts/ and served from there: they are the services' own code, most
// of it all rights reserved, so the repository holds where each comes from, never the code. Nothing reaches a service:
// every request outside the site is answered or refused here.
//
// What counts as a page, and so as one pageview:
// - the first page a visitor opens, and every page they open after it in the same tab, whether SvelteKit's router
//   shows it or the browser loads it (a page served as plain HTML, or a link from one), and Back and Forward to each;
// - a link to the same page with another query (`/about/?q=oak` from `/about/`): a new entry in the tab's history,
//   showing what the query asks for (search results, a filtered list), so it counts, except for Plausible, whose pages
//   are their paths alone: its script counts a change of path, and nothing it can be told makes it count a query;
// - never a jump to a place on the same page (an in-page anchor, the skip link), nor Back from one, nor an address
//   changed in place with no new history entry (a collection's list putting the filter, order or page a visitor chose
//   in its address, through SvelteKit's replaceState): the page stays the one the visitor opened, and Back leaves it.
// Some services' own scripts count these all the same, with nothing in their tags to stop it, and the walk below
// holds each to what it does, so a change in any of them shows: Fathom counts every `popstate`, which a jump to an
// anchor fires; Cloudflare's beacon counts every same-page navigation the Navigation API reports, a jump to an anchor
// and an address changed in place among them; Umami and Google Analytics count an address changed in place (Umami's
// one setting that would stop it, data-exclude-search, would also take every query, campaign tags among them, out of
// the addresses it reports).
// Google Analytics follows pages after the first only with its web stream's "Page changes based on browser history
// events" setting on, which lives in Google's copy of the tag for that stream (gtag.js?id=…), never in the page: the
// walk runs on a stream's tag with the setting on, and a stream's tag without it counts the first page alone, which
// Site settings tells the author to change (src/shared/integrations.ts).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import assert from 'node:assert/strict';
import { chromium, type Browser, type BrowserContext, type Page, type Request } from 'playwright';
import { readPackFile } from '../../src/main/packs/files';
import { loadBundledPacks } from '../../src/main/packs/installed';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject, packFileCopies } from '@generator/index';
import { STATIC_PAGE_JS, staticHtmlVerdict, staticPageModule } from '@generator/static-pages';
import { CLOUDFLARE_BEACON, FATHOM_SCRIPT, GTAG_SCRIPT, PLAUSIBLE_HOST, UMAMI_HOST, type IntegrationId } from '@shared/integrations';
import { DRAWN_ICON_FILES } from '@shared/site-icons';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';

const ROOT = resolve(import.meta.dirname, '../..');
const REFRESH = process.argv.includes('--refresh');
// One site folder for each checkout, so runs from two worktrees never build over each other. Resolved, because Vite
// fails to import through a symlinked project path (macOS tmpdir is one).
const SITE = join(realpathSync(tmpdir()), `so-published-analytics-${createHash('sha256').update(ROOT).digest('hex').slice(0, 10)}`);
const BUILDS = `${SITE}-builds`;
const SCRIPTS = join(ROOT, '.tmp', 'analytics-scripts');
const ORIGIN = 'https://riverside.test';
const HOST = new URL(ORIGIN).hostname;

/** The measurement ID the site is given. Google's tag for an ID it does not know is its plain tag: no history pages. */
const GA_ID = 'G-RIVERSIDE1';
/**
 * A public web stream whose tag has "Page changes based on browser history events" on, read from a public website's
 * pages: its tag is fetched and its ID changed to the site's, so the tag runs as Google made it for a stream with the
 * setting on. Any such stream's tag will do (SITEORIGIN_GA4_HISTORY_STREAM names another).
 */
const HISTORY_STREAM = process.env.SITEORIGIN_GA4_HISTORY_STREAM ?? 'G-TMR96VNVMT';

/** The services' scripts, where each is fetched from, and the file it is kept in. */
const SOURCES = {
  fathom: FATHOM_SCRIPT,
  plausible: `${PLAUSIBLE_HOST}/js/script.js`,
  umami: `${UMAMI_HOST}/script.js`,
  cloudflare: CLOUDFLARE_BEACON,
  gtag: `${GTAG_SCRIPT}?id=${GA_ID}`,
  'gtag-history': `${GTAG_SCRIPT}?id=${HISTORY_STREAM}`
} as const;
type Source = keyof typeof SOURCES;

/**
 * The services this walk covers: the first five. Simple Analytics, Pirsch, Rybbit, Microsoft Clarity and PostHog are
 * not walked yet; each needs its real script served here, a reader for its reports and the answers its script waits for.
 */
type CoveredId = Extract<IntegrationId, 'fathom' | 'plausible' | 'umami' | 'cloudflare' | 'googleAnalytics'>;

/** Each service's settings on the site. */
const SETTINGS: Record<CoveredId, Record<string, string>> = {
  fathom: { siteId: 'RIVERSDE' },
  plausible: { site: 'riverside.test' },
  umami: { websiteId: '94db1cb1-74f4-4a40-ad6c-962362670409' },
  cloudflare: { token: '0123456789abcdef0123456789abcdef' },
  googleAnalytics: { measurementId: GA_ID }
};
const SERVICES = Object.keys(SETTINGS) as CoveredId[];

function step(what: string): void {
  console.log(`analytics: ${what}`);
}

// ---------------------------------------------------------------------------------------------------------------------
// The services' scripts
// ---------------------------------------------------------------------------------------------------------------------

/** The services' scripts, fetched once (or again with --refresh) and read from .tmp/analytics-scripts/ after. */
async function serviceScripts(): Promise<Record<Source, Buffer>> {
  mkdirSync(SCRIPTS, { recursive: true });
  const record = join(SCRIPTS, 'sources.json');
  const kept: Record<string, { url: string; fetched: string; sha256: string }> = existsSync(record)
    ? JSON.parse(readFileSync(record, 'utf8'))
    : {};
  const out = {} as Record<Source, Buffer>;
  for (const [name, url] of Object.entries(SOURCES) as Array<[Source, string]>) {
    const file = join(SCRIPTS, `${name}.js`);
    if (REFRESH || !existsSync(file) || kept[name]?.url !== url) {
      const response = await fetch(url, {
        headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36' }
      });
      if (!response.ok) throw new Error(`${name}: ${url} answered ${response.status}`);
      writeFileSync(file, Buffer.from(await response.arrayBuffer()));
      kept[name] = { url, fetched: new Date().toISOString(), sha256: createHash('sha256').update(readFileSync(file)).digest('hex') };
      writeFileSync(record, JSON.stringify(kept, null, 2));
    }
    out[name] = readFileSync(file);
    // The copy is the one fetched: a script changed since would be tested under the record of another.
    const sha256 = createHash('sha256').update(out[name]).digest('hex');
    if (sha256 !== kept[name].sha256)
      throw new Error(`${file} is not the copy fetched from ${url} on ${kept[name].fetched}: run with --refresh to fetch it again.`);
    step(`${name} script from ${url}, fetched ${kept[name].fetched}, sha256 ${sha256.slice(0, 12)}`);
  }
  // The stream's tag answers for the site's ID: every mention of the stream's ID becomes the site's.
  const history = out['gtag-history'].toString('utf8');
  if (!/"function":"__ccd_em_page_view","priority":\d+,"vtp_historyEvents":true/.test(history))
    throw new Error(
      `The tag of ${HISTORY_STREAM} no longer counts page changes from the browser's history: set SITEORIGIN_GA4_HISTORY_STREAM to a web stream with "Page changes based on browser history events" on, and run with --refresh.`
    );
  out['gtag-history'] = Buffer.from(history.split(HISTORY_STREAM).join(GA_ID));
  assert.ok(!out.gtag.toString('utf8').includes('__ccd_em_page_view'), 'Google’s tag for an ID it does not know counts no page changes');
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// The site
// ---------------------------------------------------------------------------------------------------------------------

/** The site with one service added, asking visitors for consent or not. */
function site(service: CoveredId, consent: boolean): ProjectState {
  const s0 = createStarterState('business', 'Riverside Studio', false);
  const contact = s0.site.pageOrder[2];
  const ops: EditOperation[] = [
    { type: 'site.update', baseUrl: ORIGIN, integrations: { [service]: SETTINGS[service] }, ...(consent ? { privacyConsent: true } : {}) },
    { type: 'page.update', pageId: contact, preferStaticHtml: true }
  ];
  const s = applyOperations(s0, ops).state;
  assert.deepEqual(
    s.site.pageOrder.map((id) => s.pages[id].route),
    ['/', '/about/', '/contact/'],
    'the starter’s pages'
  );
  assert.equal(staticHtmlVerdict(s, contact).static, true, 'Contact is served as plain HTML');
  return s;
}

/**
 * Writes the site's generated files over the site folder, with the theme's font files the editor copies beside them
 * and stand-ins for the icons it would draw.
 */
async function writeSite(state: ProjectState): Promise<void> {
  for (const name of ['src', 'static']) rmSync(join(SITE, name), { recursive: true, force: true });
  const files = generateProject(state, { instrument: false });
  const contact = state.pages[state.site.pageOrder[2]];
  assert.equal(files.get(staticPageModule(contact)), STATIC_PAGE_JS, 'Contact’s route module says csr = false');
  for (const [path, text] of files) {
    mkdirSync(dirname(join(SITE, path)), { recursive: true });
    writeFileSync(join(SITE, path), text);
  }
  for (const copy of packFileCopies(state)) {
    mkdirSync(dirname(join(SITE, copy.path)), { recursive: true });
    writeFileSync(join(SITE, copy.path), await readPackFile(copy.pack, copy.file));
  }
  // The PNG icons and favicon.ico are pictures the editor draws (src/main/project/site-icons.ts): the build only needs
  // them to be there.
  mkdirSync(join(SITE, 'static'), { recursive: true });
  for (const file of DRAWN_ICON_FILES) writeFileSync(join(SITE, 'static', file), '');
}

/** Builds the site as it stands into BUILDS/<name>. */
function build(name: string): string {
  const log = join(BUILDS, `${name}.log`);
  const run = spawnSync(join(SITE, 'node_modules', '.bin', 'vite'), ['build'], {
    cwd: SITE,
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'production' }
  });
  writeFileSync(log, `${run.stdout}\n${run.stderr}`);
  if (run.status !== 0)
    throw new Error(`The ${name} site did not build (${log}):\n${`${run.stdout}\n${run.stderr}`.split('\n').slice(-30).join('\n')}`);
  const out = join(BUILDS, name);
  rmSync(out, { recursive: true, force: true });
  renameSync(join(SITE, 'build'), out);
  return out;
}

/** Every service's site built alone, open and asking for consent, by `${service}-${open|consent}`. */
async function buildSites(): Promise<Record<string, string>> {
  // The site's tools are kept between runs while the template's lock is the same; everything else is generated afresh.
  const lock = join(ROOT, 'templates/sveltekit-brochure/files/package-lock.json');
  const tools =
    existsSync(join(SITE, 'node_modules', '@sveltejs', 'kit', 'package.json')) &&
    existsSync(join(SITE, 'package-lock.json')) &&
    readFileSync(join(SITE, 'package-lock.json'), 'utf8') === readFileSync(lock, 'utf8');
  if (existsSync(SITE))
    for (const name of readdirSync(SITE))
      if (!(tools && name === 'node_modules')) rmSync(join(SITE, name), { recursive: true, force: true });
  mkdirSync(SITE, { recursive: true });
  rmSync(BUILDS, { recursive: true, force: true });
  mkdirSync(BUILDS, { recursive: true });
  cpSync(join(ROOT, 'templates/sveltekit-brochure/files'), SITE, { recursive: true });
  if (!tools) {
    step('installing the site’s tools');
    const ci = spawnSync('npm', ['ci', '--prefer-offline', '--no-audit', '--no-fund'], { cwd: SITE, stdio: 'inherit' });
    if (ci.status !== 0) throw new Error('the site’s tools did not install');
  }
  const out: Record<string, string> = {};
  for (const service of SERVICES)
    for (const consent of [false, true]) {
      const name = `${service}-${consent ? 'consent' : 'open'}`;
      await writeSite(site(service, consent));
      out[name] = build(name);
      step(`built ${name}`);
    }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// What each service records
// ---------------------------------------------------------------------------------------------------------------------

/**
 * One pageview as a service records it: the host it names, the page's path and query as the service keeps them, its
 * title if it sends one, and the site it is counted for (the setting the site gave it).
 */
interface Pageview {
  host: string;
  at: string;
  title?: string;
  id: string;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain',
  '.xml': 'application/xml',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2'
};
/** The host and the path and query of an address a service sends. */
const address = (href: string): Pick<Pageview, 'host' | 'at'> => {
  const url = new URL(href);
  return { host: url.hostname, at: url.pathname + url.search };
};
const json = (request: Request): Record<string, unknown> => JSON.parse(request.postData() ?? 'null') ?? {};

/**
 * Each service: the hosts its script and reports use, the address the site's tag asks for its script at (a request
 * for any other is answered as a report, so a tag naming the wrong script or ID loads nothing), and the pageviews a
 * report carries. `source`: the script it is answered with. `query`: whether its pages tell queries apart. `replaces`: whether
 * its own script counts an address changed in place. `anchors`: whether it counts a jump to an anchor on the same page
 * (see the file's comment). `titled`: whether it sends the page's title. `quiet`: how long after its last request
 * nothing more is expected (Google's tag sends its events a few at a time, seconds apart).
 */
interface Service {
  hosts: readonly string[];
  script: string;
  pageviews(request: Request, url: URL): Pageview[];
  source: Source;
  query: boolean;
  replaces: boolean;
  anchors: boolean;
  titled: boolean;
  quiet: number;
}

const SERVICE: Record<CoveredId, Service> = {
  fathom: {
    hosts: ['cdn.usefathom.com'],
    script: SOURCES.fathom,
    // An image's address for a pageview; a departure (dp), a goal or an event is none. The host (h) is sent with its
    // scheme, and only the query keys Fathom keeps (q among them), as JSON.
    pageviews: (_, url) => {
      const p = url.searchParams;
      if (url.pathname !== '/' || !p.has('sid') || !p.has('p') || p.has('dp') || p.has('gcode') || p.has('name')) return [];
      const query = new URLSearchParams(JSON.parse(p.get('qs') || '{}') as Record<string, string>).toString();
      const host = URL.canParse(p.get('h') ?? '') ? new URL(p.get('h')!).hostname : String(p.get('h'));
      return [{ host, at: p.get('p')! + (query ? `?${query}` : ''), id: p.get('sid')! }];
    },
    source: 'fathom',
    query: true,
    anchors: true,
    replaces: false,
    titled: false,
    quiet: 2_000
  },
  plausible: {
    hosts: [new URL(PLAUSIBLE_HOST).host],
    script: SOURCES.plausible,
    pageviews: (request, url) => {
      if (url.pathname !== '/api/event') return [];
      const event = json(request);
      return event.n === 'pageview' ? [{ ...address(String(event.u)), id: String(event.d) }] : [];
    },
    source: 'plausible',
    query: false,
    anchors: false,
    replaces: false,
    titled: false,
    quiet: 2_000
  },
  umami: {
    hosts: [new URL(UMAMI_HOST).host, 'gateway.umami.is', 'api-gateway.umami.dev'],
    script: SOURCES.umami,
    // A pageview is an event without a name of its own. Its address may be a path, with the host sent beside it.
    pageviews: (request, url) => {
      if (url.pathname !== '/api/send') return [];
      const sent = json(request) as {
        type?: string;
        payload?: { url?: string; hostname?: string; title?: string; name?: string; website?: string };
      };
      if (sent.type !== 'event' || !sent.payload || sent.payload.name) return [];
      const at = new URL(String(sent.payload.url), `https://${sent.payload.hostname}`);
      const host = at.hostname === sent.payload.hostname ? at.hostname : `${sent.payload.hostname} beside ${at.hostname}`;
      return [{ host, at: at.pathname + at.search + at.hash, title: sent.payload.title, id: String(sent.payload.website) }];
    },
    source: 'umami',
    query: true,
    anchors: false,
    replaces: true,
    titled: true,
    quiet: 2_000
  },
  cloudflare: {
    hosts: [new URL(CLOUDFLARE_BEACON).host, 'cloudflareinsights.com'],
    script: SOURCES.cloudflare,
    // eventType 1 is a page load (3 is its measures of the page, sent as it is left). Its location has no query.
    pageviews: (request, url) => {
      if (url.pathname !== '/cdn-cgi/rum') return [];
      const sent = json(request);
      return sent.eventType === 1 ? [{ ...address(String(sent.location)), id: String(sent.siteToken) }] : [];
    },
    source: 'cloudflare',
    query: true,
    anchors: true,
    replaces: true,
    titled: false,
    quiet: 2_000
  },
  googleAnalytics: {
    hosts: [
      new URL(GTAG_SCRIPT).host,
      'www.google-analytics.com',
      'region1.google-analytics.com',
      'analytics.google.com',
      'region1.analytics.google.com',
      'stats.g.doubleclick.net'
    ],
    script: SOURCES.gtag,
    // One request may carry several events, a line each, each line's parameters over the address's. One of its ways
    // of sending posts to the host itself, with the …/collect?… address as the body's first line.
    pageviews: (request, url) => {
      const lines = (request.postData() ?? '').split(/\r?\n/).filter(Boolean);
      const at = url.pathname.endsWith('/collect')
        ? url
        : lines[0]?.startsWith('/') && new URL(lines[0], url).pathname.endsWith('/collect')
          ? new URL(lines.shift()!, url)
          : null;
      if (!at) return [];
      return (lines.length ? lines : ['']).flatMap((line) => {
        const p = new URLSearchParams(at.search);
        for (const [k, v] of new URLSearchParams(line)) p.set(k, v);
        return p.get('en') === 'page_view' ? [{ ...address(p.get('dl')!), title: p.get('dt') ?? undefined, id: String(p.get('tid')) }] : [];
      });
    },
    source: 'gtag-history',
    query: true,
    anchors: false,
    replaces: true,
    titled: true,
    quiet: 6_000
  }
};

/** The site each service's reports should name: the setting it was given. */
const SITE_ID: Record<CoveredId, string> = {
  fathom: SETTINGS.fathom.siteId,
  plausible: SETTINGS.plausible.site,
  umami: SETTINGS.umami.websiteId,
  cloudflare: SETTINGS.cloudflare.token,
  googleAnalytics: GA_ID
};

/** What a service records as a tab goes through a walk: every page it counts, in order. */
interface Ledger {
  pageviews: Pageview[];
  /** Any request to the service at all: its script or a report. */
  requests: string[];
  quiet: number;
  /** While the visitor has yet to agree: any request to the service is an error, whenever it comes. */
  closed: boolean;
}

/** A fresh tab on the built site `root`, with `service`'s script answered with `scripts[source]`. */
async function openSite(
  browser: Browser,
  root: string,
  service: CoveredId,
  scripts: Record<Source, Buffer>,
  source: Source = SERVICE[service].source
): Promise<{ context: BrowserContext; tab: Page; ledger: Ledger; errors: string[] }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  context.setDefaultTimeout(15_000);
  // Plausible counts nothing in a browser driven by automation (navigator.webdriver) unless the page says so.
  if (service === 'plausible') await context.addInitScript('window.__plausible = true;');
  const ledger: Ledger = { pageviews: [], requests: [], quiet: SERVICE[service].quiet, closed: false };
  const errors: string[] = [];
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === ORIGIN) {
      let path: string;
      try {
        path = decodeURIComponent(url.pathname);
      } catch {
        errors.push(`not an address: ${url.href}`);
        return route.abort();
      }
      let file = join(root, path);
      if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
      // Nothing the walks open is missing: a 404 is a broken page or a report sent to the site itself, never answered.
      if (!file.startsWith(root + sep) || !existsSync(file)) {
        errors.push(`not found: ${url.href}`);
        return route.fulfill({ status: 404, contentType: MIME['.html'], body: readFileSync(join(root, '404.html')) });
      }
      return route.fulfill({ contentType: MIME[extname(file)] ?? 'application/octet-stream', body: readFileSync(file) });
    }
    const own = SERVICE[service];
    if (own.hosts.includes(url.host)) {
      ledger.requests.push(url.href);
      if (ledger.closed) errors.push(`before the visitor agreed: ${url.href}`);
      if (url.href === own.script) return route.fulfill({ contentType: 'text/javascript', body: scripts[source] });
      ledger.pageviews.push(...own.pageviews(request, url));
      return route.fulfill({
        status: url.host.includes('umami') ? 200 : 204,
        contentType: 'application/json',
        body: url.host.includes('umami') ? '{}' : ''
      });
    }
    errors.push(`unexpected request: ${url.href}`);
    return route.abort();
  });
  const tab = await context.newPage();
  tab.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
  return { context, tab, ledger, errors };
}

/**
 * Waits for a service's reports to arrive: Umami reports a page 300 ms after it changes, and Google's tag sends its
 * events a few at a time, seconds apart. Done once `count` pageviews are in, or a while after, and then once nothing
 * more has come for long enough that a late one (a second count of a page) would have.
 */
async function settled(tab: Page, ledger: Ledger, count: number): Promise<void> {
  await counted(tab, ledger, count);
  // A service that never goes quiet is checked as it stands a minute on.
  const end = Date.now() + 60_000;
  let seen = -1;
  while (seen !== ledger.requests.length && Date.now() < end) {
    seen = ledger.requests.length;
    await tab.waitForTimeout(ledger.quiet);
  }
}

/** Waits until `count` pageviews are in, or a while after. */
async function counted(tab: Page, ledger: Ledger, count: number): Promise<void> {
  const end = Date.now() + 20_000;
  while (ledger.pageviews.length < count && Date.now() < end) await tab.waitForTimeout(200);
}

/**
 * The time a visitor spends on a page before the next step: longer than Umami's 300 ms and Google's 1 s wait before
 * they report a page, as both report the address and title the page has once they do (a visitor who moves on sooner
 * may have the page after counted twice instead).
 */
const read = (tab: Page) => tab.waitForTimeout(1_500);

// ---------------------------------------------------------------------------------------------------------------------
// The walks
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The page, as the steps run inside it see it: only what they touch (this file is type-checked without the browser's
 * types).
 */
interface InPage {
  soWalk?: boolean;
  document: {
    title: string;
    documentElement: { getAttribute(name: string): string | null };
    createElement(tag: 'a'): object;
    querySelector(selector: string): { prepend(node: object): void } | null;
  };
  history: { state: unknown; replaceState(state: unknown, unused: string, url: string): void };
}

/** Marks the tab's document, to tell after a step whether the same document shows the page. */
const mark = (tab: Page) => tab.evaluate(() => ((globalThis as unknown as InPage).soWalk = true));
const marked = (tab: Page) => tab.evaluate(() => (globalThis as unknown as InPage).soWalk === true);

/** A page the tab shows after a step, and what kind of change brought it. */
interface Shown {
  kind: 'page' | 'query' | 'replace' | 'anchor';
  at: string;
  title: string;
}

/** What the tab shows now, once SvelteKit has drawn it (its title changes last), after the visitor has read it. */
async function shown(tab: Page, kind: Shown['kind'], title?: string): Promise<Shown> {
  if (title) await tab.waitForFunction((t) => (globalThis as unknown as InPage).document.title === t, title);
  const url = new URL(tab.url());
  const now: Shown = { kind, at: url.pathname + url.search, title: await tab.title() };
  await read(tab);
  return now;
}

/** The page titles, as the built pages carry them, and the shared header's links to them. */
const TITLES = { '/': 'Riverside Studio', '/about/': 'About · Riverside Studio', '/contact/': 'Contact · Riverside Studio' } as const;
const LINKS = { '/': 'Home', '/about/': 'About', '/contact/': 'Contact' } as const;
type Route = keyof typeof TITLES;

/** Clicks the shared header's link to `route`, as a visitor does (a page served as plain HTML links relatively). */
async function click(tab: Page, route: Route): Promise<void> {
  await tab.locator('header').getByRole('link', { name: LINKS[route], exact: true }).first().click();
  await tab.waitForURL(`${ORIGIN}${route}`);
}

/** Follows the shared header's link to `route`, and the page it shows. */
async function follow(tab: Page, route: Route): Promise<Shown> {
  await click(tab, route);
  return shown(tab, 'page', TITLES[route]);
}

/** The pageviews `service` should record for what the tab showed. Cloudflare's beacon keeps no query. */
function expected(service: CoveredId, steps: readonly Shown[]): Pageview[] {
  const own = SERVICE[service];
  return steps
    .filter(
      (s) =>
        s.kind === 'page' ||
        (s.kind === 'query' && own.query) ||
        (s.kind === 'replace' && own.replaces) ||
        (s.kind === 'anchor' && own.anchors)
    )
    .map((s) => ({
      host: HOST,
      at: service === 'cloudflare' ? new URL(s.at, ORIGIN).pathname : s.at,
      ...(own.titled ? { title: s.title } : {}),
      id: SITE_ID[service]
    }));
}

/** A walk through the site in one tab: what the tab has shown, step by step, and what the service has counted. */
interface Walk {
  service: CoveredId;
  name: string;
  tab: Page;
  ledger: Ledger;
  errors: string[];
  steps: Shown[];
}

function walking(site: Awaited<ReturnType<typeof openSite>>, service: CoveredId, name: string): Walk {
  return { service, name, tab: site.tab, ledger: site.ledger, errors: site.errors, steps: [] };
}

/** What the service has counted so far is what the steps so far should have been counted as, no more and no fewer. */
function compare(walk: Walk, when: string): void {
  const { service, name } = walk;
  assert.deepEqual(walk.errors, [], `${service}, ${name}, ${when}: no unexpected requests or page errors`);
  const { titled } = SERVICE[service];
  // One line per pageview, so a failure lists what was counted beside what should have been.
  const line = (p: Pageview) => [p.host + p.at, ...(titled ? [p.title] : []), p.id].join(' | ');
  const got = walk.ledger.pageviews.map(line);
  const want = expected(service, walk.steps).map(line);
  assert.deepEqual(
    got,
    want,
    `${service}, ${name}, ${when}: one pageview for each page, with its address${titled ? ' and title' : ''}\n  counted:  ${got.join('\n            ')}\n  expected: ${want.join('\n            ')}`
  );
}

/**
 * A step the tab has shown, checked before the next: the count it should add has come, and nothing else has, so a
 * page missed and another counted twice cannot even out over the walk.
 */
async function see(walk: Walk, shown: Shown): Promise<void> {
  walk.steps.push(shown);
  await counted(walk.tab, walk.ledger, expected(walk.service, walk.steps).length);
  compare(walk, `after ${shown.kind === 'page' ? '' : `${shown.kind} `}${shown.at}`);
}

/** The end of a walk: once the service has gone quiet, every page counted once and nothing more. */
async function finish(walk: Walk): Promise<void> {
  await settled(walk.tab, walk.ledger, expected(walk.service, walk.steps).length);
  compare(walk, 'at the end');
  step(`${walk.service}, ${walk.name}: ${walk.ledger.pageviews.length} pageviews, as expected`);
}

/**
 * Through the site in one tab: Home opened, then About, Home, Back, Forward and About again by SvelteKit's router, a
 * link to About with a query, the skip link and Back from it, and Contact, a page served as plain HTML, which a tab the
 * router runs in shows itself. All in one document: a marker on the window stays.
 */
async function routerWalk(browser: Browser, root: string, service: CoveredId, scripts: Record<Source, Buffer>): Promise<void> {
  const site = await openSite(browser, root, service, scripts);
  const { context, tab, ledger } = site;
  const walk = walking(site, service, 'pages shown by the router');
  await tab.goto(`${ORIGIN}/`, { waitUntil: 'load' });
  await see(walk, await shown(tab, 'page', TITLES['/']));
  // The first page is counted, and SvelteKit has started, before the visitor goes on.
  await settled(tab, ledger, 1);
  await mark(tab);
  await see(walk, await follow(tab, '/about/'));
  await see(walk, await follow(tab, '/'));
  await tab.goBack();
  await see(walk, await shown(tab, 'page', TITLES['/about/']));
  await tab.goForward();
  await see(walk, await shown(tab, 'page', TITLES['/']));
  await see(walk, await follow(tab, '/about/'));
  // A link to the same page with a query, as a visitor clicks one in the page's content.
  await tab.evaluate(() => {
    const { document } = globalThis as unknown as InPage;
    document.querySelector('main')!.prepend(Object.assign(document.createElement('a'), { href: '/about/?q=oak', textContent: 'Oak only' }));
  });
  await tab.getByRole('link', { name: 'Oak only' }).click();
  await tab.waitForURL(`${ORIGIN}/about/?q=oak`);
  await see(walk, await shown(tab, 'query', TITLES['/about/']));
  // The skip link, as a keyboard user takes it: a jump to #main on the same page, then Back from it.
  await tab.locator('a.so-skip-link').focus();
  await tab.keyboard.press('Enter');
  await tab.waitForURL(`${ORIGIN}/about/?q=oak#main`);
  await see(walk, await shown(tab, 'anchor'));
  await tab.goBack();
  await tab.waitForURL(`${ORIGIN}/about/?q=oak`);
  await see(walk, await shown(tab, 'anchor'));
  // The address changed in place, with no new history entry, as a collection's list puts the view a visitor chose
  // there (SvelteKit's replaceState, which calls the browser's).
  await tab.evaluate(() => {
    const { history } = globalThis as unknown as InPage;
    history.replaceState(history.state, '', '/about/?q=walnut');
  });
  await see(walk, await shown(tab, 'replace', TITLES['/about/']));
  await see(walk, await follow(tab, '/contact/'));
  assert.equal(await marked(tab), true, 'the router showed every page in one document');
  await finish(walk);
  await context.close();
}

/**
 * Contact, served as plain HTML (`csr = false`), opened first: no SvelteKit runs on it. Its header link to About loads
 * About as a new document.
 */
async function plainWalk(browser: Browser, root: string, service: CoveredId, scripts: Record<Source, Buffer>): Promise<void> {
  const site = await openSite(browser, root, service, scripts);
  const { context, tab, ledger } = site;
  const walk = walking(site, service, 'a page served as plain HTML');
  const modules: string[] = [];
  tab.on('request', (r) => r.url().startsWith(`${ORIGIN}/_app/`) && r.resourceType() === 'script' && modules.push(r.url()));
  await tab.goto(`${ORIGIN}/contact/`, { waitUntil: 'load' });
  await see(walk, await shown(tab, 'page', TITLES['/contact/']));
  assert.deepEqual(modules, [], 'Contact runs none of SvelteKit’s scripts');
  await mark(tab);
  await settled(tab, ledger, 1);
  await click(tab, '/about/');
  await see(walk, await shown(tab, 'page', TITLES['/about/']));
  assert.equal(await marked(tab), false, 'About loaded as a new document');
  await finish(walk);
  await context.close();
}

/**
 * The site asking for consent: nothing of the service loads on Home or on About, shown by the router, until the
 * visitor accepts on About, which is counted then; Home after it is counted as usual, and so is Home opened again with
 * the choice remembered.
 */
async function consentWalk(browser: Browser, root: string, service: CoveredId, scripts: Record<Source, Buffer>): Promise<void> {
  const site = await openSite(browser, root, service, scripts);
  const { context, tab, ledger } = site;
  const walk = walking(site, service, 'asking for consent');
  ledger.closed = true;
  await tab.goto(`${ORIGIN}/`, { waitUntil: 'load' });
  await tab.waitForFunction(
    () => (globalThis as unknown as InPage).document.documentElement.getAttribute('data-so-consent-ui') === 'choose'
  );
  // SvelteKit has started before the visitor goes on.
  await read(tab);
  await mark(tab);
  const before = await follow(tab, '/about/');
  assert.equal(await marked(tab), true, 'the router showed About');
  assert.deepEqual(ledger.requests, [], `${service}: nothing of it loads before the visitor agrees`);
  ledger.closed = false;
  await tab.locator('[data-so-consent="accept"]').click();
  await see(walk, before);
  await see(walk, await follow(tab, '/'));
  // Quiet before the reload, so a count still to come for Home is not cut off by it.
  await settled(tab, ledger, expected(service, walk.steps).length);
  await tab.reload({ waitUntil: 'load' });
  await see(walk, await shown(tab, 'page', TITLES['/']));
  await finish(walk);
  await context.close();
}

/** Contact, served as plain HTML, opened first on the site asking for consent: counted once the visitor accepts. */
async function plainConsentWalk(browser: Browser, root: string, service: CoveredId, scripts: Record<Source, Buffer>): Promise<void> {
  const plain = await openSite(browser, root, service, scripts);
  const contact = walking(plain, service, 'asking for consent on a page served as plain HTML');
  plain.ledger.closed = true;
  await plain.tab.goto(`${ORIGIN}/contact/`, { waitUntil: 'load' });
  const shownFirst = await shown(plain.tab, 'page', TITLES['/contact/']);
  assert.deepEqual(plain.ledger.requests, [], `${service}: nothing of it loads on a plain HTML page before the visitor agrees`);
  plain.ledger.closed = false;
  await plain.tab.locator('[data-so-consent="accept"]').click();
  await see(contact, shownFirst);
  await finish(contact);
  await plain.context.close();
}

/** Google's tag for a stream without the history setting counts the first page and none the router shows after it. */
async function withoutHistory(browser: Browser, root: string, scripts: Record<Source, Buffer>): Promise<void> {
  const site = await openSite(browser, root, 'googleAnalytics', scripts, 'gtag');
  const { context, tab, ledger } = site;
  const walk = walking(site, 'googleAnalytics', 'a stream without the history setting');
  await tab.goto(`${ORIGIN}/`, { waitUntil: 'load' });
  await see(walk, await shown(tab, 'page', TITLES['/']));
  await settled(tab, ledger, 1);
  await follow(tab, '/about/');
  await follow(tab, '/');
  // Long enough for a count of either to have come.
  await settled(tab, ledger, 2);
  await finish(walk);
  await context.close();
}

// ---------------------------------------------------------------------------------------------------------------------

await loadBundledPacks(ROOT);
const scripts = await serviceScripts();
const sites = await buildSites();
const browser = await chromium.launch({ headless: true });
// Every walk runs, and what each found is reported, before the script fails on any.
const failures: string[] = [];
const attempt = async (what: string, walk: () => Promise<void>) => {
  try {
    await walk();
  } catch (e) {
    failures.push(`${what}: ${e instanceof Error ? e.message : String(e)}`);
    console.error(`analytics: FAILED ${what}\n${e instanceof Error ? e.message : String(e)}`);
  }
};
try {
  for (const service of SERVICES) {
    await attempt(`${service}, pages shown by the router`, () => routerWalk(browser, sites[`${service}-open`], service, scripts));
    await attempt(`${service}, a page served as plain HTML`, () => plainWalk(browser, sites[`${service}-open`], service, scripts));
    await attempt(`${service}, asking for consent`, () => consentWalk(browser, sites[`${service}-consent`], service, scripts));
    await attempt(`${service}, asking for consent on a page served as plain HTML`, () =>
      plainConsentWalk(browser, sites[`${service}-consent`], service, scripts)
    );
  }
  await attempt('googleAnalytics, a stream without the history setting', () =>
    withoutHistory(browser, sites['googleAnalytics-open'], scripts)
  );
} finally {
  await browser.close();
}
if (failures.length) {
  console.error(`analytics: ${failures.length} walk(s) failed:\n- ${failures.map((f) => f.split('\n')[0]).join('\n- ')}`);
  process.exit(1);
}
step('every service counts every page once');
