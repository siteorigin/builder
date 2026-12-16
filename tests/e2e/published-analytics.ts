// Each analytics integration on a published website (#3608): a production build of a small site (the business
// starter's Home, About and Contact, Contact served as plain HTML with `csr = false`), made once for each service
// alone, with and without the consent banner, opened in headless Chromium with the service's real script answered
// from a local copy. What each service would record is read from the requests its own script sends.
//
//   npm run test:analytics            (npx tsx --tsconfig tsconfig.node.json tests/e2e/published-analytics.ts)
//   npm run test:analytics -- --refresh   fetches the services' scripts again
//   npm run test:analytics -- --service=ahrefs   walks one service alone (or another of those it covers)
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
//   and for DataFast, Seline and Betterloop, whose scripts also count a change of path alone;
// - never a jump to a place on the same page (an in-page anchor, the skip link), nor Back from one, nor an address
//   changed in place with no new history entry (a collection's list putting the filter, order or page a visitor chose
//   in its address, through SvelteKit's replaceState): the page stays the one the visitor opened, and Back leaves it.
// Some services' own scripts count these all the same, with nothing in their tags to stop it, and the walk below
// holds each to what it does, so a change in any of them shows: Fathom counts every `popstate`, which a jump to an
// anchor fires, and so do Cabin's, and Ahrefs' for its changed address; Cloudflare's beacon counts every same-page navigation the Navigation API reports, a jump to an anchor
// and an address changed in place among them; Umami and Google Analytics count an address changed in place (Umami's
// one setting that would stop it, data-exclude-search, would also take every query, campaign tags among them, out of
// the addresses it reports).
// Swetrix's own page views follow the address by looking every two seconds, so the site drops all but its first and
// tells it of each page: like Plausible, its pages are their paths alone.
// DataFast's script also counts one address once a minute at most when it was the last it counted, so a reload of a
// page it has just counted adds nothing.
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
import { chromium, type Browser, type BrowserContext, type Page, type Request, type Route as Routed } from 'playwright';
import { readPackFile } from '../../src/main/packs/files';
import { loadBundledPacks } from '../../src/main/packs/installed';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { installComponent, makeInstance } from '@engine/install';
import { generateProject, packFileCopies } from '@generator/index';
import { staticPageJs, staticHtmlVerdict, staticPageModule } from '@generator/static-pages';
import {
  AHREFS_SCRIPT,
  BETTERLOOP_SCRIPT,
  CABIN_SCRIPT,
  CLICKY_SCRIPTS,
  OPENPANEL_API,
  OPENPANEL_SCRIPT,
  DATAFAST_SCRIPT,
  CLOUDFLARE_BEACON,
  FATHOM_SCRIPT,
  GTAG_SCRIPT,
  PLAUSIBLE_HOST,
  SELINE_API,
  SELINE_SCRIPT,
  SWETRIX_SCRIPT,
  UMAMI_HOST,
  VEMETRIC_HUB,
  VEMETRIC_SCRIPT,
  type IntegrationId
} from '@shared/integrations';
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
  ahrefs: AHREFS_SCRIPT,
  datafast: DATAFAST_SCRIPT,
  cabin: CABIN_SCRIPT,
  openpanel: OPENPANEL_SCRIPT,
  swetrix: SWETRIX_SCRIPT,
  vemetric: VEMETRIC_SCRIPT,
  seline: SELINE_SCRIPT,
  // Its script for its own site.
  clicky: `${CLICKY_SCRIPTS}101.js`,
  betterloop: BETTERLOOP_SCRIPT,
  gtag: `${GTAG_SCRIPT}?id=${GA_ID}`,
  'gtag-history': `${GTAG_SCRIPT}?id=${HISTORY_STREAM}`
} as const;
type Source = keyof typeof SOURCES;

/**
 * The services this walk covers: these thirteen. Simple Analytics, Pirsch, Rybbit, Microsoft Clarity and PostHog are
 * not walked yet; each needs its real script served here, a reader for its reports and the answers its script waits for.
 */
type CoveredId = Extract<
  IntegrationId,
  | 'fathom'
  | 'plausible'
  | 'umami'
  | 'cloudflare'
  | 'googleAnalytics'
  | 'ahrefs'
  | 'datafast'
  | 'cabin'
  | 'openpanel'
  | 'swetrix'
  | 'vemetric'
  | 'seline'
  | 'clicky'
  | 'betterloop'
>;

/** Each service's settings on the site. */
const SETTINGS: Record<CoveredId, Record<string, string>> = {
  fathom: { siteId: 'RIVERSDE' },
  plausible: { site: 'riverside.test' },
  umami: { websiteId: '94db1cb1-74f4-4a40-ad6c-962362670409' },
  cloudflare: { token: '0123456789abcdef0123456789abcdef' },
  googleAnalytics: { measurementId: GA_ID },
  ahrefs: { dataKey: 'AbCdEf0123456789+GhIjK' },
  datafast: { websiteId: 'dfid_RiversideStudio', domain: HOST },
  cabin: {},
  openpanel: { clientId: '3f2a9c1e-7b4d-4e8a-9c2f-1a5d6e8b0c47' },
  swetrix: { projectId: 'WvZCYTrOPzSK' },
  vemetric: { token: 'AbCdEf0123456789' },
  seline: { token: '0a1b2c3d4e5f6a7' },
  clicky: { siteId: '101' },
  betterloop: { writeKey: 'bl_0123456789abcdefghijklmn' }
};
/** Every service, or the one `--service=<id>` names. */
const ONLY = process.argv.find((a) => a.startsWith('--service='))?.slice('--service='.length);
const SERVICES = (Object.keys(SETTINGS) as CoveredId[]).filter((id) => ONLY === undefined || id === ONLY);
assert.ok(SERVICES.length, `--service names one of ${Object.keys(SETTINGS).join(', ')}`);

function step(what: string): void {
  console.log(`analytics: ${what}`);
}

// ---------------------------------------------------------------------------------------------------------------------
// The services' scripts
// ---------------------------------------------------------------------------------------------------------------------

/** A visitor's ordinary browser, as its user agent says it. */
const VISITOR_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

/** The services' scripts, fetched once (or again with --refresh) and read from .tmp/analytics-scripts/ after. */
async function serviceScripts(): Promise<Record<Source, Buffer>> {
  mkdirSync(SCRIPTS, { recursive: true });
  const record = join(SCRIPTS, 'sources.json');
  const kept: Record<string, { url: string; fetched: string; sha256: string }> = existsSync(record)
    ? JSON.parse(readFileSync(record, 'utf8'))
    : {};
  const out = {} as Record<Source, Buffer>;
  const needed = new Set(SERVICES.map((service) => SERVICE[service].source));
  if (SERVICES.includes('googleAnalytics')) needed.add('gtag');
  for (const name of needed) {
    const url = SOURCES[name];
    const file = join(SCRIPTS, `${name}.js`);
    if (REFRESH || !existsSync(file) || kept[name]?.url !== url) {
      // Clicky refuses a browser's user agent that no browser sent.
      const response = await fetch(url, name === 'clicky' ? {} : { headers: { 'user-agent': VISITOR_AGENT } });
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
  if (!SERVICES.includes('googleAnalytics')) return out;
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
    // Keep one hydrated destination and one without SvelteKit for both kinds of navigation.
    { type: 'page.update', pageId: s0.site.pageOrder[1], preferStaticHtml: false },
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

/** The services whose events are walked, with the site's form and counted links. */
const EVENTS = ['ahrefs', 'datafast', 'cabin', 'openpanel', 'swetrix', 'vemetric', 'seline', 'clicky', 'betterloop'] as const;
type EventsId = (typeof EVENTS)[number];

/** Where the form on the site with events sends its messages. */
const FORM_SERVICE = 'https://forms.test/send';

/** A service's site with the theme's contact form on Home, for what its script records besides pages. */
function eventsSite(service: EventsId, consent: boolean): ProjectState {
  const s = site(service, consent);
  const form = makeInstance(s.components[installComponent(s, 'contact.form')], { provider: 'endpoint', endpoint: FORM_SERVICE });
  const home = s.pages[s.site.homePageId];
  home.nodes[form.id] = form;
  home.rootIds.push(form.id);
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
  assert.equal(files.get(staticPageModule(contact)), staticPageJs(true, false), 'Contact’s route module says csr = false');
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
  for (const service of EVENTS.filter((id) => SERVICES.includes(id)))
    for (const consent of [false, true]) {
      const name = `${service}-events-${consent ? 'consent' : 'open'}`;
      await writeSite(eventsSite(service, consent));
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
  /** Whether a reload of the page it counted last is counted again. */
  reloads: boolean;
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
    reloads: true,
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
    reloads: true,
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
    reloads: true,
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
    reloads: true,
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
    reloads: true,
    quiet: 6_000
  },
  ahrefs: {
    hosts: [new URL(AHREFS_SCRIPT).host],
    script: SOURCES.ahrefs,
    // A pageview is the event of that name; its own link clicks and form submits, and the site's events, are others.
    // Its title is not compared: it reports a page as the address changes, while the title is still the last page's.
    pageviews: (request, url) => {
      if (url.pathname !== '/api/event') return [];
      const event = json(request);
      return event.n === 'pageview' ? [{ ...address(String(event.u)), id: String(event.k) }] : [];
    },
    source: 'ahrefs',
    query: true,
    anchors: true,
    replaces: false,
    titled: false,
    reloads: true,
    quiet: 2_000
  },
  datafast: {
    hosts: [new URL(DATAFAST_SCRIPT).host],
    script: SOURCES.datafast,
    // Every report is a POST to /api/events, its kind said by `type`; its own exit clicks and the goals are others.
    pageviews: (request, url) => {
      if (url.pathname !== '/api/events') return [];
      const event = json(request);
      return event.type === 'pageview' ? [{ ...address(String(event.href)), id: String(event.websiteId) }] : [];
    },
    source: 'datafast',
    query: false,
    anchors: false,
    replaces: false,
    titled: false,
    reloads: false,
    quiet: 2_000
  },
  cabin: {
    hosts: [new URL(CABIN_SCRIPT).host, 'ping.withcabin.com'],
    script: SOURCES.cabin,
    // A pageview is /hello, after /cache has been asked whether the visitor is new; /duration and /event are others.
    pageviews: (_, url) => {
      if (url.pathname !== '/hello') return [];
      const at = address(String(url.searchParams.get('p')));
      return [{ ...at, id: at.host }];
    },
    source: 'cabin',
    query: true,
    anchors: true,
    replaces: false,
    titled: false,
    reloads: true,
    quiet: 2_000
  },
  openpanel: {
    hosts: [new URL(OPENPANEL_SCRIPT).host, new URL(OPENPANEL_API).host],
    script: SOURCES.openpanel,
    // Every report is a POST to /track; a pageview is its screen_view event, and the site's events are others.
    pageviews: (request, url) => {
      if (url.pathname !== '/track') return [];
      const { payload } = json(request) as { payload?: { name?: string; properties?: Record<string, unknown> } };
      if (payload?.name !== 'screen_view') return [];
      const { __path, __title } = payload.properties ?? {};
      return [{ ...address(String(__path)), title: String(__title), id: request.headers()['openpanel-client-id'] }];
    },
    source: 'openpanel',
    query: true,
    anchors: true,
    replaces: true,
    titled: true,
    reloads: true,
    quiet: 2_000
  },
  swetrix: {
    hosts: [new URL(SWETRIX_SCRIPT).host, 'api.swetrix.com'],
    script: SOURCES.swetrix,
    // A pageview is a POST to the log endpoint itself; /custom is an event and /hb its heartbeat.
    pageviews: (request, url) => {
      if (url.pathname !== '/log/') return [];
      const sent = json(request);
      return [{ host: HOST, at: String(sent.pg), title: String(sent.title), id: String(sent.pid) }];
    },
    source: 'swetrix',
    query: false,
    anchors: false,
    replaces: false,
    titled: true,
    reloads: true,
    quiet: 2_000
  },
  vemetric: {
    hosts: [new URL(VEMETRIC_SCRIPT).host, new URL(VEMETRIC_HUB).host],
    script: SOURCES.vemetric,
    // A pageview is an event named $$pageView, with the token in its headers; /l says the page was left.
    pageviews: (request, url) => {
      if (url.pathname !== '/e') return [];
      const event = json(request);
      return event.name === '$$pageView' ? [{ ...address(String(event.url)), id: String(request.headers().token) }] : [];
    },
    source: 'vemetric',
    query: true,
    anchors: true,
    replaces: true,
    titled: false,
    reloads: true,
    quiet: 2_000
  },
  seline: {
    hosts: [new URL(SELINE_SCRIPT).host, new URL(SELINE_API).host],
    script: SOURCES.seline,
    // Every report is a POST to /s/e; an event is one with a name. It names no host, only the project's token.
    pageviews: (request, url) => {
      if (url.pathname !== '/s/e') return [];
      const sent = json(request);
      return sent.name ? [] : [{ host: HOST, at: String(sent.pathname), id: String(sent.token) }];
    },
    source: 'seline',
    query: false,
    anchors: false,
    replaces: false,
    titled: false,
    reloads: true,
    quiet: 2_000
  },
  clicky: {
    hosts: [new URL(CLICKY_SCRIPTS).host, 'in.getclicky.com'],
    script: SOURCES.clicky,
    // Every report is a GET of /in.php; a pageview has that type, or none. It names no host, only the site's ID.
    pageviews: (_, url) => {
      const p = url.searchParams;
      if (url.pathname !== '/in.php' || (p.get('type') ?? 'pageview') !== 'pageview') return [];
      return [{ host: HOST, at: String(p.get('href')), title: p.get('title') ?? undefined, id: String(p.get('site_id')) }];
    },
    source: 'clicky',
    query: true,
    anchors: false,
    replaces: false,
    titled: true,
    reloads: true,
    quiet: 2_000
  },
  betterloop: {
    hosts: [new URL(BETTERLOOP_SCRIPT).host],
    script: SOURCES.betterloop,
    pageviews: (request, url) => {
      if (request.method() !== 'POST' || url.pathname !== '/api/ingest') return [];
      const report = json(request);
      if (!Array.isArray(report.events)) return [];
      return report.events
        .filter((event) => event.t === 'pageview')
        .map((event) => ({ ...address(new URL(event.path, String(report.url)).href), id: String(report.key) }));
    },
    source: 'betterloop',
    query: false,
    anchors: false,
    replaces: false,
    titled: false,
    reloads: true,
    quiet: 5_500
  }
};

/** The site each service's reports should name: the setting it was given. */
const SITE_ID: Record<CoveredId, string> = {
  fathom: SETTINGS.fathom.siteId,
  plausible: SETTINGS.plausible.site,
  umami: SETTINGS.umami.websiteId,
  cloudflare: SETTINGS.cloudflare.token,
  googleAnalytics: GA_ID,
  ahrefs: SETTINGS.ahrefs.dataKey,
  datafast: SETTINGS.datafast.websiteId,
  // Cabin is given no setting: it files a visit under the hostname of the address it reports.
  cabin: HOST,
  openpanel: SETTINGS.openpanel.clientId,
  swetrix: SETTINGS.swetrix.projectId,
  vemetric: SETTINGS.vemetric.token,
  seline: SETTINGS.seline.token,
  clicky: SETTINGS.clicky.siteId,
  betterloop: SETTINGS.betterloop.writeKey
};

/** What a service records as a tab goes through a walk: every page it counts, in order. */
interface Ledger {
  pageviews: Pageview[];
  /** Any request to the service at all: its script or a report. */
  requests: string[];
  /** The body of each report, in order. */
  reports: Array<Record<string, unknown>>;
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
  source: Source = SERVICE[service].source,
  /** Answers a request itself, ahead of the site and the service, when it returns true. */
  answers: (route: Routed, url: URL) => Promise<boolean> = async () => false
): Promise<{ context: BrowserContext; tab: Page; ledger: Ledger; errors: string[] }> {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    // DataFast's script counts nothing for a headless or automated browser, by its user agent and navigator.webdriver.
    ...(service === 'datafast' ? { userAgent: VISITOR_AGENT } : {})
  });
  // Swetrix's counts nothing for an automated one either.
  if (service === 'datafast' || service === 'swetrix' || service === 'vemetric')
    await context.addInitScript("Object.defineProperty(Navigator.prototype, 'webdriver', { configurable: true, get: () => false });");
  context.setDefaultTimeout(15_000);
  // Plausible counts nothing in a browser driven by automation (navigator.webdriver) unless the page says so.
  if (service === 'plausible') await context.addInitScript('window.__plausible = true;');
  // Seline's and Ahrefs' too.
  if (service === 'seline') await context.addInitScript('window.__seline = true;');
  if (service === 'ahrefs') await context.addInitScript('window.__web_analytics = true;');
  const ledger: Ledger = { pageviews: [], requests: [], reports: [], quiet: SERVICE[service].quiet, closed: false };
  const errors: string[] = [];
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (await answers(route, url)) return;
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
      if (service === 'clicky') {
        ledger.reports.push(Object.fromEntries(url.searchParams));
        // As Clicky answers a site without visitor privacy: a cookie to keep, and its recording of clicks off the site.
        return route.fulfill({
          contentType: 'application/json',
          headers: { 'access-control-allow-origin': ORIGIN, 'access-control-allow-credentials': 'true' },
          body: JSON.stringify({ c: { _jsuid: '1234567;3600' }, f: { advanced: 1 } })
        });
      }
      if (service === 'seline') {
        ledger.reports.push(json(request));
        // As Seline answers: an ID for the visitor, which its script keeps in the page and reports by beacon with from then on.
        return route.fulfill({
          contentType: 'application/json',
          headers: { 'access-control-allow-origin': '*' },
          body: '{"visitorId":"visitor-1"}'
        });
      }
      if (url.href === `${new URL(AHREFS_SCRIPT).origin}/api/error`) errors.push(`Ahrefs' script failed: ${request.postData()}`);
      // Betterloop's reports are its POSTs to /api/ingest.
      else if ((EVENTS as readonly string[]).includes(service) && (service !== 'betterloop' || request.method() === 'POST'))
        ledger.reports.push(json(request));
      return route.fulfill({
        status: url.host.includes('umami') || service === 'openpanel' ? 200 : 204,
        contentType: 'application/json',
        // DataFast reports to another origin with XHR, which reads the answer.
        // Vemetric's XHR sends credentials, which a browser takes only from an answer naming the site.
        // Betterloop's fetch sends JSON, which a browser asks about first.
        headers:
          service === 'vemetric'
            ? { 'access-control-allow-origin': ORIGIN, 'access-control-allow-credentials': 'true' }
            : service === 'betterloop'
              ? { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'Content-Type' }
              : { 'access-control-allow-origin': '*' },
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
  kind: 'page' | 'reload' | 'query' | 'replace' | 'anchor';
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

/** The pageviews the service should record. Cloudflare and Betterloop keep no query. */
function expected(service: CoveredId, steps: readonly Shown[]): Pageview[] {
  const own = SERVICE[service];
  return steps
    .filter(
      (s) =>
        s.kind === 'page' ||
        (s.kind === 'reload' && own.reloads) ||
        (s.kind === 'query' && own.query) ||
        (s.kind === 'replace' && own.replaces) ||
        (s.kind === 'anchor' && own.anchors)
    )
    .map((s) => ({
      host: HOST,
      at: service === 'cloudflare' || service === 'betterloop' ? new URL(s.at, ORIGIN).pathname : s.at,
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
  if (walk.service === 'datafast' || walk.service === 'vemetric' || walk.service === 'seline')
    assert.deepEqual(await walk.tab.context().cookies(), [], `${walk.service}, ${walk.name}: its cookieless script sets no cookies`);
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
  await see(walk, await shown(tab, 'reload', TITLES['/']));
  // A service that leaves the reload out of its count is shown to run on the reloaded page by the one after it.
  if (!SERVICE[service].reloads) await see(walk, await follow(tab, '/about/'));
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

/**
 * A service's site with events in a fresh tab: its form's service answered here (`form.status`, counting the messages it
 * hears), the site's own scripts held back until `start`, and the links out answered with an empty page.
 */
async function openEvents(browser: Browser, root: string, service: EventsId, scripts: Record<Source, Buffer>) {
  let start!: () => void;
  const held = new Promise<void>((done) => (start = done));
  const form = { status: 500, messages: 0 };
  const site = await openSite(browser, root, service, scripts, undefined, async (route, url) => {
    if (url.origin === ORIGIN && url.pathname.startsWith('/_app/') && url.pathname.endsWith('.js')) await held;
    const ours = url.href === FORM_SERVICE;
    if (ours && route.request().method() === 'POST') form.messages++;
    if (!ours && url.host !== 'away.test' && !url.pathname.endsWith('/menu.pdf')) return false;
    await route.fulfill({
      status: ours ? form.status : 200,
      contentType: ours ? 'application/json' : MIME['.html'],
      headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
      body: ours ? '{"ok":true}' : '<!doctype html><title>Elsewhere</title>'
    });
    return true;
  });
  const { context, tab } = site;
  /** Waits until the form's service has heard `count` messages and the form has its answer. */
  const answered = async (count: number) => {
    const end = Date.now() + 20_000;
    while (form.messages < count && Date.now() < end) await tab.waitForTimeout(100);
    await tab.locator('form[data-keep-draft][aria-busy="false"]').waitFor();
  };
  const link = async (name: string) => {
    const [opened] = await Promise.all([context.waitForEvent('page'), tab.getByRole('link', { name, exact: true }).click()]);
    await opened.close();
  };
  const send = () => tab.locator('form[data-keep-draft] button[type="submit"]').click();
  const fill = async () => {
    for (const [type, value] of [
      ['input[type="text"]', 'Ada'],
      ['input[type="email"]', 'ada@example.com'],
      ['textarea', 'Hello']
    ])
      for (const field of await tab.locator(`form[data-keep-draft] ${type}:visible`).all()) await field.fill(value);
  };
  return { ...site, start, form, link, fill, send, answered };
}

/** Counts the visitor's chosen link and a received form without capturing the form contents. */
async function betterloopEventsWalk(browser: Browser, root: string, scripts: Record<Source, Buffer>): Promise<void> {
  const { context, tab, ledger, errors, start, form, link, fill, send, answered } = await openEvents(browser, root, 'betterloop', scripts);
  const namedEvents = () =>
    ledger.reports
      .flatMap((report) => (Array.isArray(report.events) ? report.events : []))
      .filter((event) => event.t === 'custom' && !String(event.attrs?.name).startsWith('$'))
      .map((event) => event.attrs);
  try {
    ledger.closed = true;
    start();
    await tab.goto(`${ORIGIN}/`, { waitUntil: 'load' });
    await tab.locator('form[data-keep-draft][novalidate]').waitFor();
    await countedLinks(tab);
    await link('Book a table');
    assert.deepEqual(ledger.requests, [], 'no analytics requests before consent');

    ledger.closed = false;
    await tab.locator('[data-so-consent="accept"]').click();
    await counted(tab, ledger, 1);
    assert.deepEqual(namedEvents(), [], 'no link from before consent');
    await link('Book a table');
    await fill();
    form.status = 500;
    await send();
    await answered(1);
    await settled(tab, ledger, 1);
    assert.deepEqual(namedEvents(), [{ name: 'Book' }], 'a rejected form is not counted');

    form.status = 200;
    await send();
    await answered(2);
    await settled(tab, ledger, 1);
    assert.deepEqual(namedEvents(), [{ name: 'Book' }, { name: 'form_submitted' }], 'one accepted form and one chosen link');
    assert.ok(!JSON.stringify(ledger.reports).includes('ada@example.com'), 'no recipient data in analytics');

    assert.deepEqual(errors, []);
    step('betterloop: the chosen link and received form each counted once after consent');
  } finally {
    await context.close();
  }
}

/** A fresh page discards queued events when the visitor withdraws consent and cancels the reload. */
async function betterloopWithdrawalWalk(browser: Browser, root: string, scripts: Record<Source, Buffer>): Promise<void> {
  const { context, tab, ledger, errors } = await openSite(browser, root, 'betterloop', scripts);
  try {
    await tab.goto(`${ORIGIN}/`, { waitUntil: 'load' });
    // Fill the SDK's queue to one short of the 50 that send it at once, in the click on Reject itself: a listener on the
    // window's capture phase added before the SDK's own (which it adds once the visitor accepts) runs just ahead of it in
    // the same dispatch, with no timer of the SDK's between them. The SDK records clicks there, ahead of the consent
    // script, so the click on Reject must not be the 50th event that sends the queue the withdrawal is about to discard.
    await tab.evaluate(`addEventListener('click', (event) => {
      if (window.betterloopBuffered || !event.target.closest?.('[data-so-consent="reject"]')) return;
      for (let i = 0; i < 49; i++) window.Betterloop.track('Buffered before withdrawal');
      window.betterloopBuffered = true;
    }, { capture: true })`);
    await tab.locator('[data-so-consent="accept"]').click();
    await settled(tab, ledger, 1);
    assert.equal(ledger.pageviews.length, 1, 'the SDK was running before withdrawal');
    assert.ok(await tab.evaluate("sessionStorage.getItem('_fp_sid')"), 'the SDK keeps a session ID while it runs');

    tab.on('dialog', (dialog) => void dialog.dismiss());
    await tab.evaluate("addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; })");
    await mark(tab);
    await tab.locator('[data-so-consent="settings"]').first().click();
    await settled(tab, ledger, 1);
    const before = ledger.requests.length;
    const reportsBefore = ledger.reports.length;
    await tab.locator('[data-so-consent="reject"]:visible').click();
    await tab.waitForFunction("document.documentElement.getAttribute('data-so-consent-analytics') === 'reject'");
    assert.equal(await tab.evaluate('window.betterloopBuffered === true'), true, 'the events were queued before the consent handler ran');
    assert.equal(await tab.evaluate("sessionStorage.getItem('_fp_sid')"), null, 'withdrawal forgets the session ID');
    assert.equal(await tab.locator('#so-betterloop-sdk').getAttribute('data-key'), null);
    await tab.evaluate("window.Betterloop.track('Control after withdrawal')");
    await click(tab, '/about/');
    assert.equal(await marked(tab), true, 'withdrawal stops analytics even when the visitor cancels the reload');
    await settled(tab, ledger, 1);
    assert.deepEqual(
      ledger.reports.slice(reportsBefore).map((report) => report.events),
      [],
      'nothing is reported after withdrawal'
    );
    assert.deepEqual(ledger.requests.slice(before), [], 'no analytics requests after withdrawal');
    assert.deepEqual(errors, []);
    step('betterloop: withdrawal discards a nearly full queue and stops further collection');
  } finally {
    await context.close();
  }
}

/** An SDK download already in flight must not start collecting when its response arrives after withdrawal. */
async function betterloopPendingSdkWalk(browser: Browser, root: string, scripts: Record<Source, Buffer>): Promise<void> {
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  const { context, tab, ledger, errors } = await openSite(browser, root, 'betterloop', scripts, undefined, async (route, url) => {
    if (url.href !== BETTERLOOP_SCRIPT) return false;
    await held;
    await route.fulfill({ contentType: 'text/javascript', body: scripts.betterloop });
    return true;
  });
  try {
    await tab.setViewportSize({ width: 375, height: 812 });
    await tab.goto(`${ORIGIN}/`, { waitUntil: 'load' });
    assert.equal(await tab.locator('#so-betterloop-sdk').count(), 0, 'the SDK is not in the live document before consent');
    tab.on('dialog', (dialog) => void dialog.dismiss());
    await tab.evaluate("addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; })");
    await mark(tab);
    await Promise.all([
      tab.waitForRequest((request) => request.url() === BETTERLOOP_SCRIPT),
      tab.locator('[data-so-consent="accept"]').click()
    ]);
    await tab.locator('[data-so-consent="settings"]').first().click();
    await tab.locator('[data-so-consent="reject"]:visible').click();
    assert.equal(await marked(tab), true, 'the SDK was held while the visitor withdrew consent in the same document');
    assert.equal(await tab.locator('#so-betterloop-sdk').getAttribute('data-key'), null, 'withdrawal clears the pending script’s key');

    release();
    await tab.waitForFunction("typeof window.Betterloop?.track === 'function'");
    await tab.evaluate("window.Betterloop.track('Control after delayed SDK')");
    await settled(tab, ledger, 0);
    assert.deepEqual(ledger.requests, [], 'the delayed SDK starts no analytics after withdrawal');
    assert.deepEqual(errors, []);
    step('betterloop: delayed SDK stays silent after withdrawal on a phone-sized page');
  } finally {
    release();
    await context.close();
  }
}

/** Two links the author chose to count, as the site's Link writes one: to another site, and to a file of the site's own. */
async function countedLinks(tab: Page): Promise<void> {
  await tab.evaluate(
    (links) => {
      const { document } = globalThis as unknown as InPage;
      for (const [textContent, href, event] of links) {
        const a = Object.assign(document.createElement('a'), { textContent, href, target: '_blank' });
        (a as unknown as { setAttribute(name: string, value: string): void }).setAttribute('data-siteorigin-event', event);
        document.querySelector('main')!.prepend(a);
      }
    },
    [
      ['Book a table', 'https://away.test/book', 'Book'],
      ['Our menu', '/menu.pdf', 'Menu']
    ]
  );
}

/**
 * What DataFast's script records besides pages: each counted link as its goal (with its own exit click for one off the
 * site), and each message taken as one goal. On a site that asks, nothing before the visitor accepts, and nothing once
 * they take it back, even while the reload that follows is held up by the page.
 */
async function datafastEventsWalk(browser: Browser, root: string, scripts: Record<Source, Buffer>, consent: boolean): Promise<void> {
  const when = consent ? 'events, asking for consent' : 'events';
  const { context, tab, ledger, errors, start, form, link, fill, send, answered } = await openEvents(browser, root, 'datafast', scripts);
  const recorded = () => ledger.reports.filter((e) => e.type !== 'pageview');
  const events = async (count: number) => {
    const end = Date.now() + 20_000;
    while (recorded().length < count && Date.now() < end) await tab.waitForTimeout(200);
    await settled(tab, ledger, 0);
    return recorded().map((e) => [e.type, e.extraData]);
  };
  ledger.closed = consent;
  start();
  await tab.goto(`${ORIGIN}/`, { waitUntil: 'load' });
  await tab.locator('form[data-keep-draft][novalidate]').waitFor();
  await countedLinks(tab);
  if (consent) {
    await link('Book a table');
    form.status = 200;
    await fill();
    await send();
    await answered(1);
    await settled(tab, ledger, 0);
    assert.deepEqual(ledger.requests, [], `datafast, ${when}: nothing of it before the visitor agrees`);
    ledger.closed = false;
    await tab.locator('[data-so-consent="accept"]').click();
    form.status = 500;
    form.messages = 0;
  }
  await counted(tab, ledger, 1);
  assert.deepEqual(await events(0), [], `datafast, ${when}: nothing from before the visitor agreed is sent once they do`);
  // Exit click and goal leave in the order their listeners were added: compared by kind.
  const byKind = (all: unknown[][]) => [...all].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  await link('Book a table');
  const want: unknown[][] = [
    ['custom', { eventName: 'book', url: 'https://away.test/book' }],
    ['external_link', { url: 'https://away.test/book', text: 'Book a table' }]
  ];
  assert.deepEqual(byKind(await events(want.length)), want, `datafast, ${when}: a link to another site is one goal and one exit click`);
  await link('Our menu');
  const menu = ['custom', { eventName: 'menu', url: `${ORIGIN}/menu.pdf` }];
  assert.deepEqual((await events(3)).slice(2), [menu], `datafast, ${when}: a counted file is one goal`);
  await fill();
  await send();
  await answered(1);
  assert.equal((await events(3)).length, 3, `datafast, ${when}: a message its service refuses is not recorded`);
  form.status = 200;
  await send();
  await answered(2);
  const sent = ['custom', { eventName: 'form_submitted', form: 'contact' }];
  assert.deepEqual((await events(4)).slice(3), [sent], `datafast, ${when}: a message taken is recorded once`);
  assert.equal(ledger.pageviews.length, 1, `datafast, ${when}: the page is counted once`);
  if (consent) {
    // The page holds its reload up, so DataFast's script stays running with the visitor's yes taken back.
    tab.on('dialog', (dialog) => void dialog.dismiss());
    await tab.evaluate("addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; })");
    await mark(tab);
    const before = ledger.requests.length;
    await tab.locator('[data-so-consent="settings"]').first().click();
    await tab.locator('[data-so-consent="reject"]:visible').click();
    await link('Book a table');
    await click(tab, '/about/');
    await settled(tab, ledger, 0);
    assert.equal(await marked(tab), true, 'the page stayed');
    assert.deepEqual(ledger.requests.slice(before), [], `datafast, ${when}: nothing once the visitor takes their yes back`);
  }
  assert.deepEqual(await context.cookies(), [], `datafast, ${when}: no cookies`);
  assert.deepEqual(errors, [], `datafast, ${when}: no unexpected requests or page errors`);
  step(`datafast, ${when}: each recorded once`);
  await context.close();
}

/** The name of the event a report carries, if it is one, and what a sent form is recorded as. */
const NAMED_EVENTS = {
  // Its other reports (time on a page, /duration) have no name.
  cabin: { name: (e: Record<string, unknown>) => (typeof e.e === 'string' ? [e.e] : []), form: 'Form submitted: contact' },
  openpanel: {
    name: (e: Record<string, unknown>) => {
      const sent = e.payload as { name: string; properties: { form?: string } };
      if (sent.name === 'screen_view') return [];
      return [sent.properties.form ? `${sent.name}: ${sent.properties.form}` : sent.name];
    },
    form: 'Form submitted: contact'
  },
  seline: {
    name: (e: Record<string, unknown>) => {
      const { form } = (e.data ?? {}) as { form?: string };
      return typeof e.name === 'string' ? [form ? `${e.name}: ${form}` : e.name] : [];
    },
    form: 'Form submitted: contact'
  },
  // A goal; its own record of the click off the site is another type (outbound).
  clicky: { name: (e: Record<string, unknown>) => (e.type === 'goal' ? [String(e['goal[name]'])] : []), form: 'Form submitted: contact' }
};

/**
 * What Cabin's, OpenPanel's, Seline's and Clicky's scripts record besides pages: each counted link and each message taken as one event of
 * that name. On a site that asks, nothing before the visitor accepts, and nothing once they take it back (page views
 * included), even while the reload that follows is held up by the page.
 */
async function namedEventsWalk(
  browser: Browser,
  root: string,
  scripts: Record<Source, Buffer>,
  service: keyof typeof NAMED_EVENTS,
  consent: boolean
): Promise<void> {
  const when = consent ? 'events, asking for consent' : 'events';
  const { context, tab, ledger, errors, start, form, link, fill, send, answered } = await openEvents(browser, root, service, scripts);
  /** The names of the events sent. */
  const events = async (count: number) => {
    const names = () => ledger.reports.flatMap(NAMED_EVENTS[service].name);
    const end = Date.now() + 20_000;
    while (names().length < count && Date.now() < end) await tab.waitForTimeout(200);
    await settled(tab, ledger, 0);
    return names();
  };
  ledger.closed = consent;
  start();
  await tab.goto(`${ORIGIN}/`, { waitUntil: 'load' });
  await tab.locator('form[data-keep-draft][novalidate]').waitFor();
  await countedLinks(tab);
  if (consent) {
    await link('Book a table');
    form.status = 200;
    await fill();
    await send();
    await answered(1);
    await settled(tab, ledger, 0);
    assert.deepEqual(ledger.requests, [], `${service}, ${when}: nothing of it before the visitor agrees`);
    ledger.closed = false;
    await tab.locator('[data-so-consent="accept"]').click();
    form.messages = 0;
  }
  await counted(tab, ledger, 1);
  assert.deepEqual(await events(0), [], `${service}, ${when}: nothing from before the visitor agreed is sent once they do`);
  await link('Book a table');
  await link('Our menu');
  assert.deepEqual(await events(2), ['Book', 'Menu'], `${service}, ${when}: each counted link is one event`);
  form.status = 500;
  await fill();
  await send();
  await answered(1);
  assert.equal((await events(2)).length, 2, `${service}, ${when}: a message its service refuses is not recorded`);
  form.status = 200;
  await send();
  await answered(2);
  assert.deepEqual((await events(3)).slice(2), [NAMED_EVENTS[service].form], `${service}, ${when}: a message taken is recorded once`);
  assert.equal(ledger.pageviews.length, 1, `${service}, ${when}: the page is counted once`);
  if (consent) {
    // The page holds its reload up, so the service's script stays running with the visitor's yes taken back.
    tab.on('dialog', (dialog) => void dialog.dismiss());
    await tab.evaluate("addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; })");
    await mark(tab);
    const before = ledger.requests.length;
    await tab.locator('[data-so-consent="settings"]').first().click();
    await tab.locator('[data-so-consent="reject"]:visible').click();
    await link('Book a table');
    await click(tab, '/about/');
    await tab.goBack();
    await tab.waitForURL(`${ORIGIN}/`);
    await settled(tab, ledger, 0);
    assert.equal(await marked(tab), true, 'the page stayed');
    assert.deepEqual(ledger.requests.slice(before), [], `${service}, ${when}: nothing once the visitor takes their yes back`);
  }
  // Clicky's cookie is kept while it may run, and gone once the visitor's yes is taken back.
  const cookies = (await context.cookies()).map((c) => c.name);
  assert.deepEqual(cookies, service === 'clicky' && !consent ? ['_jsuid'] : [], `${service}, ${when}: its cookies`);
  assert.deepEqual(errors, [], `${service}, ${when}: no unexpected requests or page errors`);
  step(`${service}, ${when}: each recorded once`);
  await context.close();
}

/**
 * What Vemetric's script records besides pages: each counted link and each message taken as one event of that name,
 * beside its own record of a click off the site. On a site that asks, nothing before the visitor accepts, and nothing
 * once they take it back, even while the reload that follows is held up by the page.
 */
async function vemetricEventsWalk(browser: Browser, root: string, scripts: Record<Source, Buffer>, consent: boolean): Promise<void> {
  const when = consent ? 'events, asking for consent' : 'events';
  const { context, tab, ledger, errors, start, form, link, fill, send, answered } = await openEvents(browser, root, 'vemetric', scripts);
  /** Its events besides pageviews, once nothing more is on its way; a page's departure (/l) has no name. */
  const events = async (count: number) => {
    const recorded = () =>
      ledger.reports.flatMap((e) => (typeof e.name === 'string' && e.name !== '$$pageView' ? [[e.name, e.customData]] : []));
    const end = Date.now() + 20_000;
    while (recorded().length < count && Date.now() < end) await tab.waitForTimeout(200);
    await settled(tab, ledger, 0);
    return recorded();
  };
  ledger.closed = consent;
  start();
  await tab.goto(`${ORIGIN}/`, { waitUntil: 'load' });
  await tab.locator('form[data-keep-draft][novalidate]').waitFor();
  await countedLinks(tab);
  if (consent) {
    await link('Book a table');
    form.status = 200;
    await fill();
    await send();
    await answered(1);
    await settled(tab, ledger, 0);
    assert.deepEqual(ledger.requests, [], `vemetric, ${when}: nothing of it before the visitor agrees`);
    ledger.closed = false;
    await tab.locator('[data-so-consent="accept"]').click();
    form.messages = 0;
  }
  await counted(tab, ledger, 1);
  assert.deepEqual(await events(0), [], `vemetric, ${when}: nothing from before the visitor agreed is sent once they do`);
  await link('Book a table');
  // Its own record of a click off the site and the author's event leave in the order their listeners were added.
  assert.deepEqual(
    (await events(2)).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    [
      ['$$outboundLink', { href: 'https://away.test/book' }],
      ['Book', { url: 'https://away.test/book' }]
    ],
    `vemetric, ${when}: a link to another site is one event and one outbound click`
  );
  await link('Our menu');
  assert.deepEqual((await events(3)).slice(2), [['Menu', { url: `${ORIGIN}/menu.pdf` }]], `vemetric, ${when}: a counted file is one event`);
  form.status = 500;
  await fill();
  await send();
  await answered(1);
  assert.equal((await events(3)).length, 3, `vemetric, ${when}: a message its service refuses is not recorded`);
  form.status = 200;
  await send();
  await answered(2);
  assert.deepEqual(
    (await events(4)).slice(3),
    [['Form submitted', { form: 'contact' }]],
    `vemetric, ${when}: a message taken is recorded once`
  );
  assert.equal(ledger.pageviews.length, 1, `vemetric, ${when}: the page is counted once`);
  if (consent) {
    // The page holds its reload up, so Vemetric's script stays running with the visitor's yes taken back.
    tab.on('dialog', (dialog) => void dialog.dismiss());
    await tab.evaluate("addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; })");
    await mark(tab);
    const before = ledger.requests.length;
    await tab.locator('[data-so-consent="settings"]').first().click();
    await tab.locator('[data-so-consent="reject"]:visible').click();
    await link('Book a table');
    await click(tab, '/about/');
    await tab.goBack();
    await tab.waitForURL(`${ORIGIN}/`);
    // Its report of a page left (/l), sent when the page is hidden.
    await tab.evaluate("dispatchEvent(new Event('pagehide'))");
    await settled(tab, ledger, 0);
    assert.equal(await marked(tab), true, 'the page stayed');
    assert.deepEqual(ledger.requests.slice(before), [], `vemetric, ${when}: nothing once the visitor takes their yes back`);
  }
  assert.deepEqual(await context.cookies(), [], `vemetric, ${when}: no cookies`);
  assert.deepEqual(errors, [], `vemetric, ${when}: no unexpected requests or page errors`);
  step(`vemetric, ${when}: each recorded once`);
  await context.close();
}

/**
 * What Ahrefs' script records besides pages, on Home with the theme's contact form: its own listeners are on the form
 * and the links before SvelteKit starts (its scripts are held back until then), the order in which it would count an
 * attempt to send as well as the message. Each link clicked and each message taken is recorded once; a message refused,
 * by the form or by its service, never is. On a site that asks, nothing of it is recorded before the visitor accepts.
 */
async function ahrefsEventsWalk(browser: Browser, root: string, scripts: Record<Source, Buffer>, consent: boolean): Promise<void> {
  const when = consent ? 'events, asking for consent' : 'events';
  const { context, tab, ledger, errors, start, form, link, fill, send, answered } = await openEvents(browser, root, 'ahrefs', scripts);
  /** What has been recorded besides pages, once nothing more is on its way. */
  const recorded = () => ledger.reports.filter((e) => e.n !== 'pageview');
  const events = async (count: number) => {
    const end = Date.now() + 20_000;
    while (recorded().length < count && Date.now() < end) await tab.waitForTimeout(200);
    await settled(tab, ledger, 0);
    return recorded().map((e) => [e.n, JSON.parse(String(e.p))]);
  };
  ledger.closed = consent;
  await tab.goto(`${ORIGIN}/`, { waitUntil: 'commit' });
  await tab.locator('form[data-keep-draft]').waitFor();
  // Ahrefs' script marks a form as it adds its listener, which is later than its first pageview.
  if (!consent)
    await tab.waitForFunction(() => {
      const form = (globalThis as unknown as InPage).document.querySelector('form[data-keep-draft]');
      return (form as unknown as Record<string, unknown> | null)?.AhrefsAnalytics_submit_tracked === true;
    });
  start();
  await tab.locator('form[data-keep-draft][novalidate]').waitFor();
  await countedLinks(tab);
  if (consent) {
    form.status = 200;
    await link('Book a table');
    await link('Our menu');
    await fill();
    await send();
    await answered(1);
    await settled(tab, ledger, 0);
    assert.equal(form.messages, 1, `ahrefs, ${when}: the message went`);
    assert.deepEqual(ledger.requests, [], `ahrefs, ${when}: nothing of it before the visitor agrees`);
    ledger.closed = false;
    await tab.locator('[data-so-consent="accept"]').click();
    await counted(tab, ledger, 1);
    assert.deepEqual(await events(0), [], `ahrefs, ${when}: nothing from before the visitor agreed is sent once they do`);
    form.messages = 0;
    form.status = 500;
  }
  const want: unknown[] = [];
  await link('Book a table');
  want.push(['x-link-click', { href: 'https://away.test/book' }]);
  assert.deepEqual(await events(want.length), want, `ahrefs, ${when}: a counted link to another site is recorded once, by Ahrefs itself`);
  await link('Our menu');
  // Ahrefs' own record of a click within the site is none its reports list: the author's event is the one they see.
  want.push(['Menu', { url: `${ORIGIN}/menu.pdf` }], ['x-link-click', { href: `${ORIGIN}/menu.pdf` }]);
  // The two leave by different ways, so either may come first.
  const clicks = (await events(want.length)).sort(
    (a, b) => Number(a[1].href?.endsWith('/menu.pdf') ?? false) - Number(b[1].href?.endsWith('/menu.pdf') ?? false)
  );
  assert.deepEqual(clicks, want, `ahrefs, ${when}: a counted file is recorded by its name`);
  const seen = ledger.reports.length;
  /** What has been recorded since the clicks. */
  const since = async (count: number) => {
    await events(want.length + count);
    return ledger.reports.slice(seen).map((e) => [e.n, JSON.parse(String(e.p))]);
  };
  await send();
  assert.deepEqual([await since(0), form.messages], [[], 0], `ahrefs, ${when}: a message the form refuses is not recorded`);
  await fill();
  await send();
  await answered(1);
  assert.deepEqual([await since(0), form.messages], [[], 1], `ahrefs, ${when}: a message its service refuses is not recorded`);
  form.status = 200;
  await send();
  await answered(2);
  const sent = [['Form submitted', { form: 'contact' }]];
  assert.deepEqual([await since(1), form.messages], [sent, 2], `ahrefs, ${when}: a message taken is recorded once`);
  assert.equal(ledger.pageviews.length, 1, `ahrefs, ${when}: the page is counted once`);
  assert.deepEqual(errors, [], `ahrefs, ${when}: no unexpected requests or page errors`);
  step(`ahrefs, ${when}: each recorded once`);
  await context.close();
}

/**
 * What Swetrix's script records besides pages: each counted link as an event of its name with its address, and each
 * message taken as one event naming the form. On a site that asks, nothing before the visitor accepts, and nothing
 * once they take it back, its heartbeat included, even while the reload that follows is held up by the page.
 */
async function swetrixEventsWalk(browser: Browser, root: string, scripts: Record<Source, Buffer>, consent: boolean): Promise<void> {
  const when = consent ? 'events, asking for consent' : 'events';
  const { context, tab, ledger, errors, start, form, link, fill, send, answered } = await openEvents(browser, root, 'swetrix', scripts);
  const events = async (count: number) => {
    const sent = () => ledger.reports.flatMap((e) => (typeof e.ev === 'string' ? [[e.ev, e.meta]] : []));
    const end = Date.now() + 20_000;
    while (sent().length < count && Date.now() < end) await tab.waitForTimeout(200);
    await settled(tab, ledger, 0);
    return sent();
  };
  ledger.closed = consent;
  start();
  await tab.goto(`${ORIGIN}/`, { waitUntil: 'load' });
  await tab.locator('form[data-keep-draft][novalidate]').waitFor();
  await countedLinks(tab);
  if (consent) {
    await link('Book a table');
    form.status = 200;
    await fill();
    await send();
    await answered(1);
    await settled(tab, ledger, 0);
    assert.deepEqual(ledger.requests, [], `swetrix, ${when}: nothing of it before the visitor agrees`);
    ledger.closed = false;
    await tab.locator('[data-so-consent="accept"]').click();
    form.messages = 0;
  }
  await counted(tab, ledger, 1);
  assert.deepEqual(await events(0), [], `swetrix, ${when}: nothing from before the visitor agreed is sent once they do`);
  await link('Book a table');
  await link('Our menu');
  assert.deepEqual(
    await events(2),
    [
      ['Book', { url: 'https://away.test/book' }],
      ['Menu', { url: `${ORIGIN}/menu.pdf` }]
    ],
    `swetrix, ${when}: each counted link is one event`
  );
  form.status = 500;
  await fill();
  await send();
  await answered(1);
  assert.equal((await events(2)).length, 2, `swetrix, ${when}: a message its service refuses is not recorded`);
  form.status = 200;
  await send();
  await answered(2);
  assert.deepEqual(
    (await events(3)).slice(2),
    [['Form submitted', { form: 'contact' }]],
    `swetrix, ${when}: a message taken is recorded once`
  );
  assert.equal(ledger.pageviews.length, 1, `swetrix, ${when}: the page is counted once`);
  if (!consent) {
    // A click at once after moving on, before its script has looked at the address again.
    await click(tab, '/about/');
    await tab.waitForFunction((t) => (globalThis as unknown as InPage).document.title === t, TITLES['/about/']);
    // The layout keeps <main>, and the links put in it. The cross-fade to About takes clicks until it ends.
    await tab.waitForTimeout(600);
    await link('Book a table');
    await events(4);
    assert.equal(ledger.reports.findLast((e) => e.ev === 'Book')?.pg, '/about/', `swetrix, ${when}: filed under the page clicked on`);
  }
  if (consent) {
    // The page holds its reload up, so Swetrix's script stays running with the visitor's yes taken back.
    tab.on('dialog', (dialog) => void dialog.dismiss());
    await tab.evaluate("addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; })");
    await mark(tab);
    const before = ledger.requests.length;
    await tab.locator('[data-so-consent="settings"]').first().click();
    await tab.locator('[data-so-consent="reject"]:visible').click();
    await link('Book a table');
    await click(tab, '/about/');
    await tab.goBack();
    await tab.waitForURL(`${ORIGIN}/`);
    // Past the heartbeat it sends every 28 seconds.
    await tab.waitForTimeout(30_000);
    assert.equal(await marked(tab), true, 'the page stayed');
    assert.deepEqual(ledger.requests.slice(before), [], `swetrix, ${when}: nothing once the visitor takes their yes back`);
  }
  assert.deepEqual(await context.cookies(), [], `swetrix, ${when}: no cookies`);
  assert.deepEqual(errors, [], `swetrix, ${when}: no unexpected requests or page errors`);
  step(`swetrix, ${when}: each recorded once`);
  await context.close();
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
  if (SERVICES.includes('betterloop')) {
    await attempt('betterloop, consented events', () => betterloopEventsWalk(browser, sites['betterloop-events-consent'], scripts));
    await attempt('betterloop, a queued event on withdrawal', () =>
      betterloopWithdrawalWalk(browser, sites['betterloop-consent'], scripts)
    );
    await attempt('betterloop, SDK response after consent withdrawal', () =>
      betterloopPendingSdkWalk(browser, sites['betterloop-consent'], scripts)
    );
  }
  for (const service of SERVICES) {
    await attempt(`${service}, pages shown by the router`, () => routerWalk(browser, sites[`${service}-open`], service, scripts));
    await attempt(`${service}, a page served as plain HTML`, () => plainWalk(browser, sites[`${service}-open`], service, scripts));
    await attempt(`${service}, asking for consent`, () => consentWalk(browser, sites[`${service}-consent`], service, scripts));
    await attempt(`${service}, asking for consent on a page served as plain HTML`, () =>
      plainConsentWalk(browser, sites[`${service}-consent`], service, scripts)
    );
  }
  if (SERVICES.includes('datafast')) {
    await attempt('datafast, events', () => datafastEventsWalk(browser, sites['datafast-events-open'], scripts, false));
    await attempt('datafast, events, asking for consent', () =>
      datafastEventsWalk(browser, sites['datafast-events-consent'], scripts, true)
    );
  }
  if (SERVICES.includes('cabin')) {
    await attempt('cabin, events', () => namedEventsWalk(browser, sites['cabin-events-open'], scripts, 'cabin', false));
    await attempt('cabin, events, asking for consent', () =>
      namedEventsWalk(browser, sites['cabin-events-consent'], scripts, 'cabin', true)
    );
  }
  if (SERVICES.includes('openpanel')) {
    await attempt('openpanel, events', () => namedEventsWalk(browser, sites['openpanel-events-open'], scripts, 'openpanel', false));
    await attempt('openpanel, events, asking for consent', () =>
      namedEventsWalk(browser, sites['openpanel-events-consent'], scripts, 'openpanel', true)
    );
  }
  if (SERVICES.includes('swetrix')) {
    await attempt('swetrix, events', () => swetrixEventsWalk(browser, sites['swetrix-events-open'], scripts, false));
    await attempt('swetrix, events, asking for consent', () => swetrixEventsWalk(browser, sites['swetrix-events-consent'], scripts, true));
  }
  if (SERVICES.includes('vemetric')) {
    await attempt('vemetric, events', () => vemetricEventsWalk(browser, sites['vemetric-events-open'], scripts, false));
    await attempt('vemetric, events, asking for consent', () =>
      vemetricEventsWalk(browser, sites['vemetric-events-consent'], scripts, true)
    );
  }
  if (SERVICES.includes('seline')) {
    await attempt('seline, events', () => namedEventsWalk(browser, sites['seline-events-open'], scripts, 'seline', false));
    await attempt('seline, events, asking for consent', () =>
      namedEventsWalk(browser, sites['seline-events-consent'], scripts, 'seline', true)
    );
  }
  if (SERVICES.includes('clicky')) {
    await attempt('clicky, events', () => namedEventsWalk(browser, sites['clicky-events-open'], scripts, 'clicky', false));
    await attempt('clicky, events, asking for consent', () =>
      namedEventsWalk(browser, sites['clicky-events-consent'], scripts, 'clicky', true)
    );
  }
  if (SERVICES.includes('ahrefs')) {
    await attempt('ahrefs, events', () => ahrefsEventsWalk(browser, sites['ahrefs-events-open'], scripts, false));
    await attempt('ahrefs, events, asking for consent', () => ahrefsEventsWalk(browser, sites['ahrefs-events-consent'], scripts, true));
  }
  if (SERVICES.includes('googleAnalytics'))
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
