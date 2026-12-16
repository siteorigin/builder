/**
 * The benchmark's scenarios (scripts/perf/README.md says how to add one). A scenario is something a person does in the
 * app, a check that it still did its job, and the metrics read from the iteration's trace.
 *
 * Scenarios run as a chain in one launch of the app: each names the one it follows (`after`), which sets the app up
 * for it and is measured too. `launch` starts the app to Welcome, `open` opens the fixture from Welcome's recent
 * projects to an editable canvas, and `edit` changes the home hero's heading in the Inspector until the preview shows
 * it. `run` throws a PredicateError when the feature did not do its job, and the iteration fails: a scenario never
 * gets faster by doing less. `memory` (after `launch`) reads the memory of every process of the app at named points
 * (memory.ts), and is never reported beside a timing scenario.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { _electron as electron } from 'playwright';
import type { CDPSession, ElectronApplication, FrameLocator, Locator, Page } from 'playwright';
import { previewLocatorPoint } from '../../tests/driver/act';
import { desktopInMain, type DesktopCall } from '../../tests/driver/desktop';
import { killTree, processTable, type ProcessEntry } from '../../tests/driver/processes';
import { editorWindow, sessionEnv } from '../../tests/driver/session';
import { headlessSwitches } from '../../src/main/headless-desktop';
import { HISTORY_LIMIT, type BuilderApi, type ProjectSnapshot } from '../../src/shared/api';
import type { PerfAttrs, PerfRecord } from '../../src/shared/perf';
import type { EntryDoc, ProjectState, SiteRedirect } from '../../src/shared/types';
import { FONTS_DIR, generateProject, STYLES_DIR } from '../../src/generator/index';
import type { ChatMessage, Conversation } from '../../src/shared/api';
import {
  DONE,
  envelopeReply,
  MockOpenAIServer,
  sseChunk,
  textReply,
  toolCallReply,
  type MockReply
} from '../../tests/unit/mock-openai-server';
import { createStarterState, themeSamples } from '../../src/catalogue/starters';
import { reviewPages } from '../../src/shared/review-edition';
import { projectFolderName } from '../../src/shared/project-name';
import { fixturePng, ROOT, type FixtureSpec } from './fixtures';
import { isAssetSort, sortAssets } from '../../src/shared/asset-order';
import { electronSource, growthMetrics, readingMetrics, type MemoryProbe, type MemoryReading } from './memory';
import {
  GALLERY_COUNT,
  galleryPhotos,
  type GalleryPhoto,
  LIBRARY_COUNT,
  libraryPhotos,
  PHOTO_COUNT,
  PHOTO_HEIGHT,
  PHOTO_WIDTH,
  photoSpec,
  scenarioHeicPhotos,
  scenarioPhotos,
  SYNC_PHOTO_COUNT,
  syncPhotoName,
  syncPhotos
} from './photos';
import { atRevision, Collector, counter, delta, forScenario, inProc, median, percentile, type Measured, type Trace } from './results';
import { WP_AUTHORS, WP_UNVERIFIED, WP_DRAFTS, WP_MENU_ITEMS, WP_PAGES, WP_PICTURES, WP_POSTS, wordpressExport, wpPost } from './wordpress';
import { canvasTarget, selectionGrip } from './canvas';
import { ATTACHED_PX, readFrame, summarizeOffsets, type FrameReading, type Pixels, type ReadingGeometry } from './outline';
import { displayName } from '../../src/engine/tree';
import { layersPage, type LayersPage } from './layers-page';
import { THEME_QUERY } from './themes';
import { tokenVar } from '../../src/shared/styles';

/** The feature did not do its job: the iteration fails, whatever its timings. */
export class PredicateError extends Error {}

export function expect(cond: unknown, message: string): asserts cond {
  if (!cond) throw new PredicateError(message);
}

/** What a fixture holds, for checking that it opened whole. */
export interface FixtureFacts {
  spec: FixtureSpec | { name: 'fresh'; title: '' };
  pages: number;
  entries: number;
  assets: number;
  projectComponents: number;
  homePageId: string;
  /** The home page's address, which the canvas reports when its page is ready. */
  homeRoute: string;
  /** The home hero, the first placement on the home page with a Heading. */
  heroId: string;
  /** Its heading, as the preview first shows it. */
  heading: string;
}

/** A new installation has no projects or installed themes. It can only run the launch scenario. */
export const FIRST_RUN: FixtureFacts = {
  spec: { name: 'fresh', title: '' },
  pages: 0,
  entries: 0,
  assets: 0,
  projectComponents: 0,
  homePageId: '',
  homeRoute: '',
  heroId: '',
  heading: ''
};

/** The first node in `doc` (depth first, in document order) with a string `props.heading`. */
export function findHeading(doc: unknown, id?: string): { id: string; heading: string } | null {
  const stack: unknown[] = [doc];
  while (stack.length) {
    const v = stack.pop();
    if (!v || typeof v !== 'object') continue;
    const node = v as { id?: unknown; props?: { heading?: unknown } };
    if (typeof node.id === 'string' && typeof node.props?.heading === 'string' && (id === undefined || node.id === id))
      return { id: node.id, heading: node.props.heading };
    const children = Array.isArray(v) ? v : Object.values(v);
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return null;
}

export function fixtureFacts(spec: FixtureSpec, state: ProjectState): FixtureFacts {
  const home = state.pages[state.site.homePageId];
  const hero = findHeading(home);
  if (!hero) throw new Error(`The ${spec.name} fixture's home page has no placement with a Heading to edit.`);
  return {
    spec,
    pages: Object.keys(state.pages).length,
    entries: Object.values(state.collections ?? {}).reduce((n, c) => n + Object.keys((c as { entries?: object }).entries ?? {}).length, 0),
    assets: Object.keys(state.assets.assets).length,
    projectComponents: Object.values(state.components).filter((c) => c.owner === 'project').length,
    homePageId: state.site.homePageId,
    homeRoute: home.route,
    heroId: hero.id,
    heading: hero.heading
  };
}

export interface ScenarioContext {
  app: ElectronApplication;
  /** The editor's window. A scenario that closes it and brings up another (`noWindow`) sets this to the new one: the
   *  runner's marks and memory readings follow it. */
  win: Page;
  fixture: FixtureFacts;
  /** The project folder this iteration opens. */
  projectDir: string;
  /**
   * A second copy of the fixture, trusted and in Recent projects behind the first, put back with it for every
   * iteration: what `switch` opens over the first. Null when no scenario asked for one.
   */
  otherProjectDir: string | null;
  iteration: number;
  /** How long to wait once a scenario's job is done before ending it, so work it set off afterwards is counted. */
  settleMs: number;
  /**
   * How long the pointer rests on the fixture's card before `open` clicks it (#1767), as a person's does: 0 clicks it
   * straight away, as the Open dialog or Enter pressed at once would open it.
   */
  leadMs: number;
  /** When the project's files were last put in place (ms, Date.now): opening waits for them to settle first. */
  restoredAt: number;
  /** Mark a point in both processes, with each one's counters. */
  mark(name: string, attrs?: PerfAttrs): Promise<void>;
  /**
   * The trace once `done` says it has what is needed, or as it is when `timeoutMs` passes. It never throws: a mark that
   * did not arrive is the measurement's to report (a missing mark), not a sign that the app is not where it should be.
   */
  waitTrace(done: (t: Trace) => boolean, timeoutMs?: number): Promise<Trace>;
  /** Memory readings (memory.ts): only in a chain with a memory scenario, so nothing else ever reads or collects. */
  memory?: MemoryProbe;
}

export interface Scenario {
  name: string;
  /** The scenario this one follows in the same launch; null for the one that starts the app. */
  after: string | null;
  description: string;
  run(ctx: ScenarioContext): Promise<void>;
  /** This scenario's metrics from the iteration's trace, and the memory readings its run took (in the order taken). */
  measure(trace: Trace, fixture: FixtureFacts, readings?: MemoryReading[]): Collector;
  /** A memory scenario: it collects garbage and waits for the app to settle, so it is never reported beside a timing one. */
  memory?: boolean;
  /** How many designs the launch's signed catalogue fixture should offer. */
  themeCount?: number;
  /** How long its run may take, when not the runner's usual deadline. */
  deadlineMs?: number;
}

/** The editor page's globals, inside `win.evaluate` (the scripts are not compiled with the DOM's types). Cast inline:
 *  Playwright sends only the function's own source to the page. */
type EditorPage = { builder: BuilderApi };
/** The little of the DOM the chat scenario reads inside `win.waitForFunction`, typed the same way. */
type DomElement = { textContent: string | null; querySelector(selector: string): DomElement | null };
type DomPage = {
  document: { querySelector(selector: string): DomElement | null; querySelectorAll(selector: string): Iterable<DomElement> };
};

/** The preview frame of the canvas. */
const preview = (win: Page): FrameLocator => win.frameLocator('.frame-box iframe');

/** How long a project's files must be left alone before an open reads them as a person's would be (session.ts settleMs). */
const FILES_SETTLE_MS = 3500;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Long enough after a panel or tab is chosen for the workspace save it sets off (300 ms later) to have landed. */
const WORKSPACE_SAVE_WAIT_MS = 1000;

/** The bytes `sent` snapshots carried; a snapshot whose size could not be told leaves the total missing, never short. */
function bytesSent(m: Collector, name: string, sent: PerfRecord[]) {
  if (sent.some((r) => typeof r.attrs?.bytes !== 'number')) m.need(`${name} (a snapshot whose size could not be told)`, undefined);
  else
    m.count(
      name,
      sent.reduce((n, r) => n + (r.attrs!.bytes as number), 0),
      'bytes'
    );
}

/** React commits between two editor marks; missing when the editor said it could not count them (never a false zero). */
function commits(m: Collector, trace: Trace, name: string, from: PerfRecord | undefined, to: PerfRecord | undefined) {
  if (trace.first('perf.reactCommitsUncounted')) m.need(`${name} (the editor could not count React commits)`, undefined);
  else m.count(name, counter(to, 'react.commits') - counter(from, 'react.commits'));
}

/**
 * The editor's walks of every collection entry for the site's addresses (shared/collections.ts `siteEntries`) between
 * two of its marks: work that follows the project's size. Missing when the editor never counted them, never a zero.
 */
function entryWalks(m: Collector, name: string, from: PerfRecord | undefined, to: PerfRecord | undefined) {
  if (!from || !to) return;
  if (from.c?.['collections.siteEntries'] === undefined || to.c?.['collections.siteEntries'] === undefined)
    m.need(`${name} (the editor never counted its walks of every entry)`, undefined);
  else m.count(name, counter(to, 'collections.siteEntries') - counter(from, 'collections.siteEntries'));
}

/** The editor's work over the whole project that `rendererWork` reports, as `<prefix><Metric>`: counters of lib/perf.ts. */
const RENDERER_WALKS = [
  ['instancesOf', 'tree.instancesOf'],
  ['instancesOfNodes', 'tree.instancesOfNodes'],
  ['seoOverviews', 'seo.overviews'],
  ['sampleContactWalks', 'walk.sampleContacts'],
  ['sampleContactFields', 'walk.sampleContactFields'],
  ['headerNoticeWalks', 'walk.headerNotices'],
  ['assetLabelWalks', 'walk.assetLabels'],
  ['tokenUseWalks', 'walk.tokenUses'],
  ['seoDocumentWalks', 'walk.seoDocuments']
] as const;
const RENDERER_WALK_TIMES = [
  ['sampleContactMs', 'walk.sampleContactsMs'],
  ['headerNoticeMs', 'walk.headerNoticesMs'],
  ['assetLabelMs', 'walk.assetLabelsMs'],
  ['tokenUseMs', 'walk.tokenUsesMs'],
  ['seoDocumentMs', 'walk.seoDocumentsMs']
] as const;

/**
 * What the editor did between two of its marks for a change, beside its commits: the components React rendered, the
 * store's updates and the selectors they ran, and its walks over the whole project (each search of every tree for a
 * component's placements and the nodes it read, the sample contact scan and the content fields it read, the image library's labels, the site styles'
 * uses, the SEO lists, the header notices past their end) with the time the timed ones took, and that time added up (`walkMs`). Missing when the editor
 * never counted one, never a zero.
 */
function rendererWork(m: Collector, name: (metric: string) => string, from: PerfRecord | undefined, to: PerfRecord | undefined) {
  if (!from || !to) return;
  const gained = (metric: string, c: string, ms = false) => {
    if (from.c?.[c] === undefined || to.c?.[c] === undefined) m.need(`${name(metric)} (the editor never counted ${c})`, undefined);
    else if (ms) m.ms(name(metric), counter(to, c) - counter(from, c));
    else m.count(name(metric), counter(to, c) - counter(from, c));
  };
  gained('rendererRenders', 'react.renders');
  gained('storeUpdates', 'store.updates');
  gained('selectorRuns', 'store.selectorRuns');
  for (const [metric, c] of RENDERER_WALKS) gained(metric, c);
  for (const [metric, c] of RENDERER_WALK_TIMES) gained(metric, c, true);
  m.ms(
    name('walkMs'),
    RENDERER_WALK_TIMES.reduce((n, [, c]) => n + counter(to, c) - counter(from, c), 0)
  );
}

/** The longest main-process stall in [from, to], 0 when there was none. */
function stallMax(trace: Trace, from: PerfRecord | undefined, to: PerfRecord | undefined): number {
  if (!from || !to) return 0;
  return Math.max(0, ...trace.all('main.stall', inProc('main'), from.t, to.t).map((r) => r.ms ?? 0));
}

// ---------------------------------------------------------------------------
// launch
// ---------------------------------------------------------------------------

export const launch: Scenario = {
  name: 'launch',
  after: null,
  description: 'Start the app to an interactive Welcome screen with the recent project or the first-run introduction.',
  async run(ctx) {
    const { win, app } = ctx;
    await win.locator('.welcome').waitFor({ timeout: 60_000 });
    if (ctx.fixture.spec.name === 'fresh') {
      await win.locator('.welcome-hero .hero-art svg.sketch-pic').waitFor({ timeout: 30_000 });
      expect((await win.locator('.recent-card').count()) === 0, 'a fresh profile lists a recent project');
      const catalogue = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.app.catalogue());
      expect(!catalogue.packs.length && !catalogue.refused.length, 'a fresh install found or refused a theme');
    } else {
      const card = win.locator('.recent-card', { hasText: ctx.fixture.spec.title }).first();
      await card.waitFor({ timeout: 30_000 });
      expect(await card.isEnabled(), 'the fixture’s recent-project card is not enabled');
      // A missing project still has an enabled card. It opens a folder picker, and a second copy can share this title.
      expect((await card.getAttribute('data-warm')) === realpathSync(ctx.projectDir), 'the recent-project card does not open the fixture');
    }
    const create = win.locator('.welcome-new-project');
    expect((await create.isVisible()) && (await create.isEnabled()), 'New project is missing or disabled');
    expect(
      (await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot())) === null,
      'a project is open at launch'
    );
    const shown = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible()));
    expect(!shown, 'a window was shown: the run must stay headless');
    // Welcome can be ready before the theme packs are verified and their catalogue has arrived: what is measured waits
    // for those too.
    await ctx.waitTrace(
      (t) =>
        ['launch.readyToShow', 'launch.recentsShown', 'launch.firstInteractive', 'launch.loadPacks', 'launch.catalogueReceived'].every(
          (name) => !!t.first(name)
        ),
      15_000
    );
    // Welcome is still the screen once the catalogue arrives, including an empty one.
    expect(await win.locator('.welcome').isVisible(), 'Welcome did not stay once the theme catalogue arrived');
  },
  measure(trace) {
    const m = new Collector();
    const main = (name: string) => m.need(name, trace.first(name, inProc('main')));
    const start = main('launch.processStart');
    for (const name of ['launch.mainLoaded', 'launch.appReady', 'launch.windowCreated', 'launch.readyToShow'])
      m.since(name, start, main(name));
    m.since('launch.importMain', main('launch.mainImport'), main('launch.mainLoaded'));
    m.since('launch.setup', main('launch.appReady'), main('launch.windowCreating'));
    m.since('launch.createWindow', main('launch.windowCreating'), main('launch.windowCreated'));
    // The editor's page and script, from the window being made: its page starting, parsed, the script's first line
    // running (load and compile done), every module it imports up front evaluated, and the theme catalogue arriving.
    const editor = (name: string) => m.need(name, trace.first(name, inProc('renderer')));
    for (const name of [
      'launch.firstRender',
      'launch.firstInteractive',
      'launch.recentsShown',
      'launch.pageStart',
      'launch.pageParsed',
      'launch.scriptStart',
      'launch.scriptEvaluated',
      'launch.catalogueReceived'
    ])
      m.since(name, start, editor(name));
    m.since(
      'launch.scriptCompile',
      trace.first('launch.pageParsed', inProc('renderer')),
      trace.first('launch.scriptStart', inProc('renderer'))
    );
    m.since(
      'launch.scriptEvaluate',
      trace.first('launch.scriptStart', inProc('renderer')),
      trace.first('launch.scriptEvaluated', inProc('renderer'))
    );
    const made = main('launch.windowCreated');
    m.since('launch.windowToFirstRender', made, editor('launch.firstRender'));
    // Take the latest signal in each launch, before computing medians. Electron can still be waiting for its first
    // frame when React has installed the command listeners and shown the list (or the first-run introduction).
    const interactive = editor('launch.firstInteractive');
    const shown = editor('launch.recentsShown');
    const ready = main('launch.readyToShow');
    const welcome = interactive && shown ? (interactive.t >= shown.t ? interactive : shown) : undefined;
    const usable = welcome && ready ? (welcome.t > ready.t ? welcome : ready) : undefined;
    m.since('launch.windowToWelcome', made, welcome);
    m.since('launch.welcomeReady', start, usable);
    const packs = main('launch.loadPacks');
    m.span('launch.loadPacks', packs);
    m.count('launch.packFilesHashed', delta(packs, 'files.hashed'));
    commits(m, trace, 'launch.rendererCommits', undefined, shown);
    // What the main process read and hashed before it made the window (theme packs are verified file by file).
    m.count('launch.filesReadBeforeWindow', counter(made, 'files.read'));
    m.count('launch.filesHashedBeforeWindow', counter(made, 'files.hashed'));
    m.ms('launch.mainStallMax', stallMax(trace, start, usable));
    return m;
  }
};

// ---------------------------------------------------------------------------
// open
// ---------------------------------------------------------------------------

export const open: Scenario = {
  name: 'open',
  after: 'launch',
  description:
    'Open the fixture from its recent-project card on Welcome, through the page kept from its last opening shown in the canvas, to the canvas bridge reporting the home page ready to edit.',
  async run(ctx) {
    const { fixture } = ctx;
    // A person's project has been left alone a while: freshly copied files are read in full, so they settle first.
    const wait = ctx.restoredAt + FILES_SETTLE_MS - Date.now();
    if (wait > 0) await sleep(wait);
    await ctx.mark('scenario.start', { scenario: 'open' });
    await openFromWelcome(ctx, ctx.leadMs);
    await checkOpened(ctx);
    await ctx.waitTrace((t) => !!t.first('canvas.ready', homeReady(fixture), forScenarioStart(t, 'open')), 15_000);
    await sleep(ctx.settleMs);
    await ctx.mark('scenario.end', { scenario: 'open' });
    await ctx.waitTrace(
      (t) => !!t.first('scenario.end', forScenario('open', 'renderer')) && !!t.first('scenario.end', forScenario('open', 'main'))
    );
  },
  measure: openMetrics('kept')
};

/**
 * The same click through to the live page taking picks, whether the opening could show the picture or had to show
 * the outline. An opening can finish reading its documents before it finishes checking the picture (KeptPages.taken).
 * Count those misses and time what the author saw in either case. The original open still requires the picture.
 */
export const openPage: Scenario = {
  name: 'openPage',
  after: 'launch',
  description: 'Open a recent project to its live, editable home page, after any picture of it has gone.',
  async run(ctx) {
    await open.run(ctx);
    expect(!(await ctx.win.getByTestId('kept-page').isVisible()), 'the picture still covers the live page');
  },
  measure: openMetrics('live')
};

function openMetrics(until: 'kept' | 'live'): Scenario['measure'] {
  return (trace, fixture) => {
    const m = new Collector();
    const begin = trace.first('scenario.start', forScenario('open', 'renderer'));
    const end = trace.first('scenario.end', forScenario('open', 'main'));
    const from = begin?.t ?? Infinity;
    const req = m.need('open.requested', trace.first('open.requested', inProc('renderer'), from));
    const at = req?.t ?? Infinity;
    const ready = m.need('canvas.ready', trace.first('canvas.ready', homeReady(fixture), at));
    const span = (name: string) => m.need(name, trace.first(name, inProc('main'), at));
    // With a lead, the pointer came to rest on the card first: the preview may have started from then (#1767).
    const pointed = trace.first('open.pointed', forScenario('open', 'renderer'), from, at);
    const controllerOpen = span('controller.open');
    const session = span('session.open');
    const attach = span('controller.attach');
    const runtime = span('controller.startRuntime');
    const endMain = m.need('scenario.end (main)', end);
    m.span('open.controller', controllerOpen);
    m.span('open.session', session);
    for (const phase of ['formatCheck', 'lock', 'prepare', 'recover', 'read', 'localState', 'validate'])
      m.span(`open.session.${phase}`, span(`session.open.${phase}`));
    // The open's own publication (never a new project's first, `initial`), wherever it runs: inside session.open or
    // after it, before the canvas is ready.
    const publish = m.need(
      'session.publish',
      trace.first('session.publish', (r) => r.proc === 'main' && r.attrs?.initial === false, at, ready?.t)
    );
    m.span('open.publish', publish);
    // A publication that took the record the project's last one left (#4395), proving its files current without
    // generating them or reading them back, says so; any other is the full one.
    const reopened = publish?.attrs?.reopen === 'hit';
    if (publish) m.count('open.reopenHit', reopened ? 1 : 0);
    // The open's sweep of history blobs and unused assets, wherever it runs, until the scenario ends.
    const sweep = m.need('session.sweep', trace.first('session.sweep', inProc('main'), at, endMain?.t));
    m.span('open.sweep', sweep);
    // Both of its generations, the website's and the preview's: a sum missing one would look faster than it is. Only a
    // publication that says it took the record generates neither.
    const variant = (v: string) =>
      trace.all(
        'session.generate',
        (r) => r.proc === 'main' && r.attrs?.variant === v,
        publish ? publish.t - (publish.ms ?? 0) : Infinity,
        publish?.t
      );
    const clean = variant('clean');
    const dev = variant('dev');
    // One that says so yet generated is held to both.
    const generatedNone = reopened && !clean.length && !dev.length;
    if (publish && !generatedNone && !clean.length) m.need('session.generate (clean)', undefined);
    if (publish && !generatedNone && !dev.length) m.need('session.generate (dev)', undefined);
    if (generatedNone) m.ms('open.generate', 0);
    else if (clean.length && dev.length)
      m.ms(
        'open.generate',
        [...clean, ...dev].reduce((n, r) => n + (r.ms ?? NaN), 0)
      );
    m.span('open.attach', attach);
    const assetCheck = span('controller.assetCheck');
    m.span('open.assetCheck', assetCheck);
    m.span('open.startRuntime', runtime);
    const firstSent = m.need('controller.snapshotSent', trace.first('controller.snapshotSent', inProc('main'), at));
    m.since('open.firstSnapshotSent', req, firstSent);
    // What the editor's first snapshot waited for: each of these that ended before it was sent.
    const before = (name: string, r?: (x: PerfRecord) => boolean) =>
      trace.all(name, (x) => x.proc === 'main' && (!r || r(x)), at, firstSent?.t ?? -Infinity).length;
    m.count('open.generationsBeforeSnapshot', before('session.generate'));
    m.count('open.sweepsBeforeSnapshot', before('session.sweep'));
    m.count('open.assetChecksBeforeSnapshot', before('controller.assetCheck'));
    // The editor's code loaded and evaluated, which the click asks for while the main process opens the project: the
    // launch's first, as each iteration is a launch of its own (negative were it loaded before the click).
    m.since('open.editorEvaluated', req, m.need('editor.evaluated', trace.first('editor.evaluated', inProc('renderer'))));
    m.since(
      'open.editorShown',
      req,
      m.need(
        'renderer.commit (editor)',
        trace.first('renderer.commit', (r) => r.attrs?.screen === 'editor', at)
      )
    );
    // The page as it last rendered, kept from the fixture's last opening, drawn in the canvas while its preview starts
    // (#1766): no later than the editor, on a fixture opened before.
    if (until === 'kept') {
      m.since('open.keptPageShown', req, m.need('canvas.keptPageShown', trace.first('canvas.keptPageShown', inProc('renderer'), at)));
    } else {
      // canvas.ready is the bridge's word. Only after the first screen (including images and fonts) replaces a
      // kept picture does the editor let the page take picks and report canvas.pageReady.
      const live = m.need('canvas.pageReady', trace.first('canvas.pageReady', homeReady(fixture), ready?.t ?? at, endMain?.t));
      const picture = trace.first('canvas.keptPageShown', (r) => r.proc === 'renderer' && r.attrs?.path === fixture.homeRoute, at, live?.t);
      m.since('open.pageReady', req, live);
      m.since('open.firstPageShown', req, picture ?? live);
      m.count('open.withoutPicture', picture ? 0 : 1);
    }
    const forked = previewStart(m, trace, 'open', req, pointed?.t ?? at, ready);
    if (pointed) m.since('open.lead', pointed, req);
    // Whether the server the canvas loaded the page from was forked before the click: one started when it was pointed at.
    if (forked && req) m.count('open.warmTaken', forked.t < req.t ? 1 : 0);
    m.since('open.canvasReady', req, ready);
    // What the author watches as "Starting preview": the editor shown to the page ready to edit in its canvas.
    m.since(
      'open.editorToCanvasReady',
      trace.first('renderer.commit', (r) => r.attrs?.screen === 'editor', at),
      ready
    );
    // Everything the main process counted from the click to the scenario's end, so work moved after the editor
    // appears (a publication, a sweep) is still counted.
    const startMain = m.need('scenario.start (main)', trace.first('scenario.start', forScenario('open', 'main')));
    const sum = (name: string) => counter(endMain, name) - counter(startMain, name);
    m.count('open.filesRead', sum('files.read'));
    m.count('open.docsRead', sum('docs.read'));
    m.count('open.filesHashed', sum('files.hashed'));
    m.count('open.durableWrites', sum('fs.durableWrites'));
    m.count('open.fsyncs', sum('fs.fsyncs'));
    m.count('open.publishFilesRead', delta(publish, 'files.read'));
    m.count('open.publishFilesHashed', delta(publish, 'files.hashed'));
    m.count('open.publishFilesWritten', delta(publish, 'fs.writes'));
    m.count('open.publishSyncCalls', delta(publish, 'fs.syncCalls'));
    m.count('open.publishStats', delta(publish, 'files.stats'));
    m.count('open.publishBytesHashed', delta(publish, 'files.hashedBytes'), 'bytes');
    const sent = trace.all('controller.snapshotSent', inProc('main'), at, ready?.t);
    m.count('open.snapshotsSent', sent.length);
    bytesSent(m, 'open.snapshotBytes', sent);
    m.count('open.reloadFromDisk', trace.all('session.reloadFromDisk', inProc('main'), at, endMain?.t).length);
    commits(m, trace, 'open.rendererCommits', req, ready);
    m.ms('open.mainStallMax', stallMax(trace, req, ready));
    return m;
  };
}

/**
 * The preview's start after `req` (#960), phase by phase, all marked by the preview process that served the page the
 * canvas reported ready (`ready`): the last to start listening after `from` and before it, never one stopped unused.
 * Forked, the worker given its start, the project's Vite loaded, its server made, listening (`runtime.ready`), the
 * canvas's first page asked for and its answer gone; with the three stretches between the fork, the server listening,
 * that answer and `ready`. Each is timed from `req`: one that came before it (a server started when the project was
 * pointed at, with `from` the pointing) is negative. Returns that process's fork.
 */
function previewStart(
  m: Collector,
  trace: Trace,
  prefix: string,
  req: PerfRecord | undefined,
  from: number,
  ready: PerfRecord | undefined
): PerfRecord | undefined {
  if (!ready) return;
  const listening = m.need('runtime.ready', trace.all('runtime.ready', inProc('main'), from, ready.t).at(-1));
  if (!listening) return;
  const worker = listening.attrs?.worker;
  const ofWorker = (r: PerfRecord) => r.proc === 'main' && worker !== undefined && r.attrs?.worker === worker;
  const at = (name: string) => m.need(name, trace.first(name, ofWorker, from));
  const [forked, started, loaded, created, asked, answered] = [
    'runtime.forked',
    'runtime.started',
    'runtime.viteLoaded',
    'runtime.serverCreated',
    'runtime.firstRequest',
    'runtime.firstResponse'
  ].map(at);
  m.since(`${prefix}.runtimeForked`, req, forked);
  m.since(`${prefix}.runtimeStarted`, req, started);
  m.since(`${prefix}.runtimeViteLoaded`, req, loaded);
  m.since(`${prefix}.runtimeServerCreated`, req, created);
  m.since(`${prefix}.runtimeReady`, req, listening);
  m.since(`${prefix}.runtimeFirstRequest`, req, asked);
  m.since(`${prefix}.runtimeFirstResponse`, req, answered);
  m.since(`${prefix}.forkToListen`, forked, listening);
  m.since(`${prefix}.listenToFirstResponse`, listening, answered);
  m.since(`${prefix}.firstResponseToCanvasReady`, answered, ready);
  return forked;
}

/**
 * Open the fixture from its recent-project card on Welcome, to the preview showing the home hero's heading, editable.
 * With `leadMs`, the pointer rests on the card that long before the click (#1767), from the `open.pointed` mark.
 */
async function openFromWelcome(ctx: ScenarioContext, leadMs = 0, dir?: string): Promise<void> {
  const { win, fixture } = ctx;
  // A copy of the fixture shares its title: its card is told apart by the folder it opens.
  const card = dir
    ? win.locator(`.recent-card[data-warm=${JSON.stringify(dir)}]`)
    : win.locator('.recent-card', { hasText: fixture.spec.title }).first();
  if (leadMs > 0) {
    // Marked first, so the mark is in the trace before anything the pointing starts, however long marking takes.
    await ctx.mark('open.pointed', { scenario: 'open', leadMs });
    await card.hover();
    const rested = Date.now();
    await sleep(Math.max(0, leadMs - (Date.now() - rested)));
  }
  await card.click();
  await win.locator('.editor').waitFor({ timeout: 120_000 });
  const frame = preview(win);
  await frame.locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 120_000 });
  await frame.getByRole('heading', { name: fixture.heading, exact: true, level: 1 }).first().waitFor({ timeout: 30_000 });
}

/** The fixture opened whole and writable, from its own folder (or `dir`, a copy of it): its pages, posts, images,
 *  components and home hero. */
async function checkOpened(ctx: ScenarioContext, dir = ctx.projectDir): Promise<void> {
  const { win, fixture } = ctx;
  const snap = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
  expect(snap, 'no project is open');
  expect(!snap.readOnly, `the project opened read-only: ${snap.readOnly?.reason ?? ''}`);
  expect(snap.dir === dir, `another project opened: ${snap.dir}`);
  const facts = {
    pages: Object.keys(snap.state.pages).length,
    entries: Object.values(snap.state.collections ?? {}).reduce(
      (n, c) => n + Object.keys((c as { entries?: object }).entries ?? {}).length,
      0
    ),
    assets: Object.keys(snap.state.assets.assets).length,
    projectComponents: Object.values(snap.state.components).filter((c) => c.owner === 'project').length
  };
  for (const k of ['pages', 'entries', 'assets', 'projectComponents'] as const)
    expect(facts[k] === fixture[k], `the project opened with ${facts[k]} ${k}, not ${fixture[k]}`);
  expect(snap.state.site.homePageId === fixture.homePageId, 'the project opened with another home page');
  expect(
    findHeading(snap.state.pages[fixture.homePageId], fixture.heroId)?.heading === fixture.heading,
    'the home hero opened with another heading'
  );
}

/** When a scenario's start mark reached the trace from the editor; Infinity before it has. */
function forScenarioStart(t: Trace, scenario: string): number {
  return t.first('scenario.start', forScenario(scenario, 'renderer'))?.t ?? Infinity;
}

/** The canvas reporting the fixture's home page ready to edit: not another page, a component preview, or Preview mode. */
const homeReady =
  (fixture: FixtureFacts) =>
  (r: PerfRecord): boolean =>
    r.proc === 'renderer' && r.attrs?.mode === 'edit' && r.attrs?.studio === false && r.attrs?.path === fixture.homeRoute;

// ---------------------------------------------------------------------------
// switch
// ---------------------------------------------------------------------------

/** How long the first project's preview server and lock may take to go once the second project is ready to edit. */
const SWITCH_LEFT_MS = 15_000;

/** The project's lock file (src/main/project/session.ts), there while this app holds the project. */
const lockFile = (dir: string) => join(dir, '.siteorigin', 'lock.json');

export const switchProject: Scenario = {
  name: 'switch',
  after: 'open',
  description:
    'With the fixture open, open a second copy of it with File > Open Project…, to the canvas bridge reporting its home page ready to edit; the first project’s preview server must stop and its lock go.',
  async run(ctx) {
    const { app, win, fixture } = ctx;
    const other = ctx.otherProjectDir;
    expect(other, 'no second project was prepared to switch to');
    expect(existsSync(lockFile(ctx.projectDir)), 'the first project is not locked before the switch');
    const wait = ctx.restoredAt + FILES_SETTLE_MS - Date.now();
    if (wait > 0) await sleep(wait);
    // The folder chooser File > Open Project… shows is answered through the app's chooser fixtures
    // (src/main/headless-desktop.ts), never by patching the dialog. Inline: the runner's compiler wraps named inner
    // functions in a helper the main process does not have, so the driver's own *InMain functions cannot be sent.
    const answered = await app.evaluate(
      (_electron, paths) => {
        const fixtures = (
          globalThis as Record<symbol, { editor: number | null; setAnswers(a: unknown[], o: { request: null }): string[] } | undefined>
        )[Symbol.for('siteorigin.desktopFixtures')];
        return fixtures && fixtures.editor !== null ? fixtures.setAnswers([{ dialog: 'open', paths }], { request: null }).length : 0;
      },
      [other]
    );
    expect(answered === 1, 'the app answers no choosers, or has no editor window: it was not launched by a test');
    await ctx.mark('scenario.start', { scenario: 'switch' });
    // Chosen as the menu bar chooses it: the item's own click, for the editor window (never focused: it is headless).
    const chosen = await app.evaluate(({ Menu, BrowserWindow }) => {
      const id = (globalThis as Record<symbol, { editor: number | null } | undefined>)[Symbol.for('siteorigin.desktopFixtures')]?.editor;
      const win = typeof id === 'number' ? BrowserWindow.fromId(id) : null;
      const item = Menu.getApplicationMenu()?.getMenuItemById('open-project');
      if (!win || !item || !item.enabled || item.label !== 'Open Project…') return false;
      item.click(
        {
          triggeredByAccelerator: false,
          shiftKey: false,
          ctrlKey: false,
          altKey: false,
          metaKey: false
        } as unknown as Electron.KeyboardEvent,
        win,
        win.webContents
      );
      return true;
    });
    expect(chosen, 'File > Open Project… is not there to choose, or is disabled');
    // The second project in the editor, then its page ready to edit in the canvas: never the first project's.
    const deadline = Date.now() + 120_000;
    let snap: Awaited<ReturnType<BuilderApi['project']['snapshot']>> = null;
    while (Date.now() < deadline) {
      snap = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
      if (snap?.dir === other) break;
      await sleep(25);
    }
    expect(snap?.dir === other, `the second project did not open: ${snap?.dir ?? 'no project is open'}`);
    const t = await ctx.waitTrace((t) => !!switchReady(t, fixture), 120_000);
    expect(switchReady(t, fixture), 'the canvas never reported the second project’s home page ready to edit');
    await preview(win).getByRole('heading', { name: fixture.heading, exact: true, level: 1 }).first().waitFor({ timeout: 30_000 });
    snap = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
    expect(snap?.dir === other, `another project is open after the switch: ${snap?.dir ?? 'none'}`);
    expect(!snap.readOnly, `the second project opened read-only: ${snap.readOnly?.reason ?? ''}`);
    const facts = {
      pages: Object.keys(snap.state.pages).length,
      entries: Object.values(snap.state.collections ?? {}).reduce(
        (n, c) => n + Object.keys((c as { entries?: object }).entries ?? {}).length,
        0
      ),
      assets: Object.keys(snap.state.assets.assets).length,
      projectComponents: Object.values(snap.state.components).filter((c) => c.owner === 'project').length
    };
    for (const k of ['pages', 'entries', 'assets', 'projectComponents'] as const)
      expect(facts[k] === fixture[k], `the second project opened with ${facts[k]} ${k}, not ${fixture[k]}`);
    expect(
      findHeading(snap.state.pages[fixture.homePageId], fixture.heroId)?.heading === fixture.heading,
      'the second project’s home hero opened with another heading'
    );
    // The first project's preview server always stops, and its lock goes with it.
    const left = await ctx.waitTrace((t) => !!oldWorkerExited(t, fixture), SWITCH_LEFT_MS);
    expect(oldWorkerExited(left, fixture), 'the first project’s preview server was never stopped');
    const lockDeadline = Date.now() + SWITCH_LEFT_MS;
    while (existsSync(lockFile(ctx.projectDir)) && Date.now() < lockDeadline) await sleep(50);
    expect(!existsSync(lockFile(ctx.projectDir)), 'the first project is still locked after the switch');
    expect(existsSync(lockFile(other)), 'the second project is not locked');
    await sleep(ctx.settleMs);
    await ctx.mark('scenario.end', { scenario: 'switch' });
    await ctx.waitTrace(
      (t) => !!t.first('scenario.end', forScenario('switch', 'renderer')) && !!t.first('scenario.end', forScenario('switch', 'main'))
    );
  },
  measure(trace, fixture) {
    const m = new Collector();
    const begin = trace.first('scenario.start', forScenario('switch', 'renderer'));
    const from = begin?.t ?? Infinity;
    const req = m.need('open.requested', trace.first('open.requested', inProc('renderer'), from));
    const at = req?.t ?? Infinity;
    const ready = m.need('canvas.ready', switchReady(trace, fixture));
    const span = (name: string) => m.need(name, trace.first(name, inProc('main'), at));
    m.span('switch.controller', span('controller.open'));
    m.span('switch.session', span('session.open'));
    m.span('switch.close', span('controller.close'));
    m.span('switch.attach', span('controller.attach'));
    m.span('switch.startRuntime', span('controller.startRuntime'));
    previewStart(m, trace, 'switch', req, at, ready);
    m.since('switch.canvasReady', req, ready);
    // The first project's server stopping, which the second's start need not wait for, but which must always happen.
    m.since('switch.oldServerExited', req, m.need('runtime.exited (the first project’s)', oldWorkerExited(trace, fixture)));
    m.ms('switch.mainStallMax', stallMax(trace, req, ready));
    return m;
  }
};

/** The preview process that served the first project's canvas in `open` (the last listening before it), reported gone. */
function oldWorkerExited(t: Trace, fixture: FixtureFacts): PerfRecord | undefined {
  const shown = t.first('canvas.ready', homeReady(fixture), forScenarioStart(t, 'open'));
  const listening = shown && t.all('runtime.ready', inProc('main'), -Infinity, shown.t).at(-1);
  return listening
    ? t.first('runtime.exited', (r) => r.proc === 'main' && r.attrs?.worker === listening.attrs?.worker, shown.t)
    : undefined;
}

/**
 * The canvas reporting the second project's home page ready to edit: after the switch was asked for, after a preview
 * process forked since then was listening, and after the second project was attached (the first project's canvas let
 * go of by then), so the first project's canvas is never taken for it.
 */
function switchReady(t: Trace, fixture: FixtureFacts): PerfRecord | undefined {
  const req = t.first('open.requested', inProc('renderer'), forScenarioStart(t, 'switch'));
  if (!req) return undefined;
  const forked = t.first('runtime.forked', inProc('main'), req.t);
  const listening = forked && t.first('runtime.ready', (r) => r.proc === 'main' && r.attrs?.worker === forked.attrs?.worker, forked.t);
  const attach = t.first('controller.attach', inProc('main'), req.t);
  if (!listening || !attach) return undefined;
  return t.first('canvas.ready', homeReady(fixture), Math.max(listening.t, attach.t - (attach.ms ?? 0)));
}

// ---------------------------------------------------------------------------
// edit
// ---------------------------------------------------------------------------

/**
 * `<prefix>.generate`, every generation of both variants in [from, to] (the website's and the preview's), and
 * `<prefix>.generateCheck`, the part of them the generation cache spent finding which files' inputs are unchanged: a
 * sum missing a variant would look faster than it is. With them, `<prefix>.generateLooked`, the things read that the
 * cache looked up in the new state (each once a state), and `<prefix>.generateDerived`, the derived values among them
 * it worked out (src/generator/cache.ts).
 */
function generation(m: Collector, trace: Trace, prefix: string, from: number, to: number) {
  const variant = (name: string, v: string) => trace.all(name, (r) => r.proc === 'main' && r.attrs?.variant === v, from, to);
  const clean = variant('session.generate', 'clean');
  const dev = variant('session.generate', 'dev');
  if (!clean.length) m.need('session.generate (clean)', undefined);
  if (!dev.length) m.need('session.generate (dev)', undefined);
  if (clean.length && dev.length)
    m.ms(
      `${prefix}.generate`,
      [...clean, ...dev].reduce((n, r) => n + (r.ms ?? NaN), 0)
    );
  const checks = [...variant('session.generateCheck', 'clean'), ...variant('session.generateCheck', 'dev')];
  if (!checks.some((r) => r.attrs?.variant === 'clean') || !checks.some((r) => r.attrs?.variant === 'dev'))
    m.need('session.generateCheck (both variants)', undefined);
  else {
    m.ms(
      `${prefix}.generateCheck`,
      checks.reduce((n, r) => n + (typeof r.attrs?.ms === 'number' ? r.attrs.ms : NaN), 0)
    );
    const sum = (attr: string) => checks.reduce((n, r) => n + (typeof r.attrs?.[attr] === 'number' ? (r.attrs[attr] as number) : NaN), 0);
    for (const [metric, attr] of [
      ['generateLooked', 'looked'],
      ['generateDerived', 'derived']
    ] as const) {
      const n = sum(attr);
      if (Number.isFinite(n)) m.count(`${prefix}.${metric}`, n);
      else m.need(`session.generateCheck (${attr})`, undefined);
    }
  }
}

export const EDITED_HEADING = 'Benchmark heading';

/**
 * Change the home hero's Heading in the Inspector to `text` and the iteration, bracketed as `scenario`, and check that the
 * edit landed: the project moved one revision, its document on disk holds the heading, the preview shows it. `check` adds
 * a scenario's own. Each scenario types its own text, so none leaves the page another one will make (whose version
 * History would then hold already).
 */
async function editHeroHeading(
  ctx: ScenarioContext,
  scenario: string,
  text: string,
  check?: (after: ProjectSnapshot, target: number) => void
) {
  const { win, fixture } = ctx;
  const heading = `${text} ${ctx.iteration}`;
  const before = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
  expect(before, 'no project is open');
  // Choosing what to edit is not timed: the edit starts when the Heading is committed.
  const hero = win.getByRole('treeitem', { name: 'Split hero' }).first();
  // Layers is open already when another edit ran before this one in the same launch: pressing it again would close it.
  if (!(await hero.isVisible())) await win.getByRole('button', { name: 'Layers', exact: true }).first().click();
  await hero.click();
  await showRailView(win, 'inspect');
  const field = win.getByRole('textbox', { name: 'Heading', exact: true }).first();
  await field.waitFor({ timeout: 15_000 });
  // Choosing the panel and tab saves the workspace 300 ms later: that save lands before the edit starts, not in it,
  // whatever --settle is.
  await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
  await ctx.mark('scenario.start', { scenario });
  await field.fill(heading);
  await win.keyboard.press('Tab');
  await preview(win).getByRole('heading', { name: heading, exact: true, level: 1 }).first().waitFor({ timeout: 60_000 });
  const target = before.revision + 1;
  await ctx.waitTrace((t) => !!t.first('canvas.revisionApplied', atRevision(target)), 30_000);
  const after = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
  expect(after && after.revision === target, `the edit left the project at revision ${after?.revision}, not ${target}`);
  expect(
    findHeading(after.state.pages[fixture.homePageId], fixture.heroId)?.heading === heading,
    'the project does not hold the new heading on the home hero'
  );
  const doc = join(ctx.projectDir, 'siteorigin', 'pages', `${fixture.homePageId}.json`);
  const saved = existsSync(doc) ? (JSON.parse(readFileSync(doc, 'utf8')) as unknown) : null;
  expect(
    findHeading(saved, fixture.heroId)?.heading === heading,
    'the home page’s document on disk does not hold the new heading on the home hero'
  );
  check?.(after, target);
  await sleep(ctx.settleMs);
  await ctx.mark('scenario.end', { scenario });
  await ctx.waitTrace(
    (t) => !!t.first('scenario.end', forScenario(scenario, 'renderer')) && !!t.first('scenario.end', forScenario(scenario, 'main'))
  );
}

/** The project-wide checks an edit's main process works out (#966), with the record kinds they are read from. */
const SESSION_CHECKS = [
  // The save gate's check of the new state, and the snapshot's: the problems Project Health lists.
  ['saveCheck', 'saving'],
  ['diagnostics', 'diagnostics'],
  ['assetUsages', 'usages'],
  ['themeUpdates', 'updates']
] as const;
const BATCH_CHECKS = [
  ['batchSyncedEntries', 'apply.syncedEntries'],
  ['batchItemStates', 'apply.itemStates'],
  ['batchCollectionSources', 'apply.collectionSources'],
  ['batchDependencies', 'apply.dependencies']
] as const;

/**
 * What an edit spends checking and deriving from the whole project: the batch's own checks once it is applied (in the
 * apply, `until`), and each check and value of the session's worked out from the edit to the scenario's end, so one
 * moved later is still counted. Each is a time and how many times it was worked out: a check the edit no longer needs
 * is 0 of both, never missing.
 */
function checkMetrics(
  m: Collector,
  trace: Trace,
  name: (metric: string) => string,
  at: number,
  until: number,
  end: PerfRecord | undefined
) {
  const to = end?.t ?? -Infinity;
  const sum = (rs: PerfRecord[]) => rs.reduce((n, r) => n + (r.ms ?? NaN), 0);
  const parts: number[] = [];
  const add = (metric: string, rs: PerfRecord[]) => {
    const ms = sum(rs);
    parts.push(ms);
    m.ms(name(metric), ms);
    m.count(name(`${metric}Runs`), rs.length);
  };
  const batch = m.need('apply.batchChecks', trace.first('apply.batchChecks', inProc('main'), at, until));
  m.span(name('batchChecks'), batch);
  if (batch?.ms !== undefined) parts.push(batch.ms);
  for (const [metric, span] of BATCH_CHECKS) m.ms(name(metric), sum(trace.all(span, inProc('main'), at, until)));
  // Every operation's sweep of item styles that departed with their items, a walk of every page's tree.
  add('itemStyles', trace.all('apply.itemStyles', inProc('main'), at, until));
  for (const [metric, check] of SESSION_CHECKS)
    add(
      metric,
      trace.all('session.check', (r) => r.proc === 'main' && r.attrs?.check === check, at, to)
    );
  add('versionsInfo', trace.all('session.versionsInfo', inProc('main'), at, to));
  m.ms(
    name('checks'),
    parts.reduce((n, v) => n + v, 0)
  );
  const snapshots = trace.all('controller.snapshot', inProc('main'), at, to);
  m.ms(name('snapshotBuild'), sum(snapshots));
  m.count(name('snapshotBuilds'), snapshots.length);
}

/**
 * What the preview's server did with the saves between two main-process marks (src/runtime/publication-gate.ts,
 * worker.ts, dev-plugin.ts; counted there and added to the main process's counters): the watcher's file events and those
 * of the editor's temporary files among them, a released batch waiting out a file the watcher never reported
 * (`settleTimeouts`) or reloading the page because its updates were not all gathered in time (`collectTimeouts`), the
 * updates and full reloads the page was sent, the project files hashed to see whether they were edited outside the app,
 * and the holds' wait for the page to show the save before (`catchUp`, its time, and `catchUpCapped`, those that waited
 * it out). A build that never counted the watcher's events is missing them, never reported as none.
 */
const PREVIEW_COUNTS = [
  ['previewWatchEvents', 'preview.watchEvents'],
  ['previewTmpEvents', 'preview.tmpEvents'],
  ['previewSettleTimeouts', 'preview.settleTimeouts'],
  ['previewCollectTimeouts', 'preview.collectTimeouts'],
  ['previewUpdates', 'preview.updates'],
  ['previewFullReloads', 'preview.fullReloads'],
  ['previewOutsideHashes', 'preview.outsideHashes'],
  ['previewCatchUpCapped', 'preview.catchUpCapped']
] as const;
function previewCounts(m: Collector, name: (metric: string) => string, from: PerfRecord | undefined, to: PerfRecord | undefined) {
  if (!from || !to) return;
  if (to.c?.['preview.watchEvents'] === undefined)
    return void m.need(`${name('previewWatchEvents')} (the preview never counted its watcher's events)`, undefined);
  for (const [metric, c] of PREVIEW_COUNTS) m.count(name(metric), counter(to, c) - counter(from, c));
  m.ms(name('previewCatchUp'), counter(to, 'preview.catchUpMs') - counter(from, 'preview.catchUpMs'));
}

/** The metrics of an edit bracketed as `scenario`, each named `<scenario>.<metric>`. */
function measureEdit(trace: Trace, scenario: string): Collector {
  const m = new Collector();
  const name = (metric: string) => `${scenario}.${metric}`;
  const begin = trace.first('scenario.start', forScenario(scenario, 'renderer'));
  const req = m.need('edit.requested', trace.first('edit.requested', inProc('renderer'), begin?.t ?? Infinity));
  const at = req?.t ?? Infinity;
  const target = typeof req?.attrs?.revision === 'number' ? req.attrs.revision + 1 : NaN;
  const applied = m.need('controller.apply', trace.first('controller.apply', atRevision(target), at));
  const until = applied?.t ?? Infinity;
  const inApply = (mark: string) => m.need(mark, trace.first(mark, inProc('main'), at, until));
  m.span(name('apply'), applied);
  m.span(name('sessionApply'), inApply('session.apply'));
  m.span(name('validateOperations'), inApply('session.validateOperations'));
  m.span(name('applyOperations'), inApply('session.applyOperations'));
  m.span(name('validate'), inApply('session.validateState'));
  // Every generation of both variants, the website's and the preview's: a sum missing one would look faster than it is.
  generation(m, trace, scenario, at, until);
  m.span(name('changedDocs'), inApply('session.changedDocs'));
  m.count(name('docsCopied'), delta(applied, 'apply.docsCopied'));
  m.count(name('docsSerialized'), delta(applied, 'docs.serialized'));
  m.span(name('persist'), inApply('session.persist'));
  const publish = inApply('session.publish');
  m.span(name('publish'), publish);
  // The save's wait for the preview to hold its updates (the page's catch-up with the save before included).
  m.span(name('holdWait'), inApply('runtime.hold'));
  const release = inApply('runtime.release');
  m.since(name('hmrRelease'), req, release);
  const changed = m.need('session.changed', trace.first('session.changed', atRevision(target), at));
  m.since(name('changed'), req, changed);
  const snapshotSent = m.need('controller.snapshotSent', trace.first('controller.snapshotSent', atRevision(target), at));
  const snapshotReceived = m.need('renderer.snapshotReceived', trace.first('renderer.snapshotReceived', atRevision(target), at));
  const rendererCommit = m.need('renderer.commit', trace.first('renderer.commit', atRevision(target), at));
  m.since(name('snapshotSent'), req, snapshotSent);
  m.since(name('snapshotReceived'), req, snapshotReceived);
  m.since(name('rendererCommit'), req, rendererCommit);
  // The change reaching the editor, stretch by stretch (#967): the main process putting the editor's copy together and
  // sending it, IPC carrying it to the editor's handler, and the editor taking it in to React's commit that shows it.
  m.since(name('changedToSent'), changed, snapshotSent);
  m.since(name('sentToReceived'), snapshotSent, snapshotReceived);
  m.since(name('receivedToCommit'), snapshotReceived, rendererCommit);
  m.since(name('previewPublished'), req, m.need('runtime.published', trace.first('runtime.published', atRevision(target), at)));
  const shown = m.need('canvas.revisionApplied', trace.first('canvas.revisionApplied', atRevision(target), at));
  m.since(name('previewApplied'), req, shown);
  // The save's files on their way to the page, stretch by stretch: the watcher reporting them to the publication gate,
  // which hands them to Vite (releaseToHanded); Vite working out their update, sent to the page (handedToSent); the
  // revision sent after it (sentToPublished); the page fetching and applying it (publishedToApplied).
  const handed = m.need('runtime.gateHanded', trace.first('runtime.gateHanded', inProc('main'), release?.t ?? Infinity));
  const gateSent = m.need('runtime.gateSent', trace.first('runtime.gateSent', inProc('main'), handed?.t ?? Infinity));
  const published = trace.first('runtime.published', atRevision(target), at);
  m.since(name('releaseToHanded'), release, handed);
  m.since(name('handedToSent'), handed, gateSent);
  m.since(name('sentToPublished'), gateSent, published);
  m.since(name('publishedToApplied'), published, shown);
  m.count(name('durableWrites'), delta(applied, 'fs.durableWrites'));
  m.count(name('fsyncs'), delta(applied, 'fs.fsyncs'));
  m.count(name('fileWrites'), delta(applied, 'fs.writes'));
  // The whole edit's synchronous filesystem calls, path stats and bytes hashed, then the publication's own.
  m.count(name('syncCalls'), delta(applied, 'fs.syncCalls'));
  m.count(name('fileStats'), delta(applied, 'files.stats'));
  m.count(name('bytesHashed'), delta(applied, 'files.hashedBytes'), 'bytes');
  m.count(name('publishFilesRead'), delta(publish, 'files.read'));
  m.count(name('publishFilesHashed'), delta(publish, 'files.hashed'));
  m.count(name('publishBytesHashed'), delta(publish, 'files.hashedBytes'), 'bytes');
  m.count(name('publishFilesWritten'), delta(publish, 'fs.writes'));
  m.count(name('publishDurableWrites'), delta(publish, 'fs.durableWrites'));
  m.count(name('publishFsyncs'), delta(publish, 'fs.fsyncs'));
  m.count(name('publishSyncCalls'), delta(publish, 'fs.syncCalls'));
  m.count(name('publishStats'), delta(publish, 'files.stats'));
  const endMain = m.need('scenario.end (main)', trace.first('scenario.end', forScenario(scenario, 'main')));
  const endRenderer = m.need('scenario.end (renderer)', trace.first('scenario.end', forScenario(scenario, 'renderer')));
  previewCounts(m, name, m.need('scenario.start (main)', trace.first('scenario.start', forScenario(scenario, 'main'))), endMain);
  checkMetrics(m, trace, name, at, until, endMain);
  // Garbage collection (history blobs, unused assets): the sweeps the edit waited on before it was acknowledged, and
  // every sweep until the scenario ends, so a sweep moved later is still seen, never taken for one that was dropped.
  const awaited = trace.all('session.sweep', inProc('main'), at, changed?.t ?? -Infinity);
  m.count(name('sweepsAwaited'), awaited.length);
  m.ms(
    name('sweepAwaited'),
    awaited.reduce((n, r) => n + (r.ms ?? NaN), 0)
  );
  m.count(name('sweeps'), trace.all('session.sweep', inProc('main'), at, endMain?.t ?? -Infinity).length);
  const sent = trace.all('controller.snapshotSent', inProc('main'), at, endMain?.t);
  m.count(name('snapshotsSent'), sent.length);
  bytesSent(m, name('snapshotBytes'), sent);
  m.count(name('reloadFromDisk'), trace.all('session.reloadFromDisk', inProc('main'), at, endMain?.t).length);
  commits(m, trace, name('rendererCommits'), req, endRenderer);
  entryWalks(m, name('siteEntryWalks'), req, endRenderer);
  rendererWork(m, name, req, endRenderer);
  m.ms(name('mainStallMax'), stallMax(trace, req, shown));
  return m;
}

export const edit: Scenario = {
  name: 'edit',
  after: 'open',
  description: 'Change the home hero’s Heading in the Inspector and wait for the preview to show it.',
  run: (ctx) => editHeroHeading(ctx, 'edit', EDITED_HEADING),
  measure: (trace) => measureEdit(trace, 'edit')
};

// ---------------------------------------------------------------------------
// edits
// ---------------------------------------------------------------------------

/** How many edits the `edits` scenario makes. */
export const EDITS = 20;
/** How long it waits after a save for the file watch to go off before it sends the next edit anyway. */
export const WATCH_WAIT_MS = 5000;
/** How long it gives the app to take the change made outside it before saving the file again. */
const OUTSIDE_WAIT_MS = 15_000;
const OUTSIDE_SAVES = 6;
/** The heading the `edits` scenario writes into the home page's file outside the app. */
export const OUTSIDE_HEADING = 'Benchmark heading changed outside';

/** The `k`th of an iteration's edits to the hero's heading. */
export const editsHeading = (iteration: number, k: number) => `${EDITED_HEADING} ${iteration}.${k}`;

export const edits: Scenario = {
  name: 'edits',
  after: 'open',
  description: `Change the home hero’s Heading in the Inspector ${EDITS} times, each as the file watch goes off for the save before it, then change the home page’s file outside the app and wait for the editor to take it.`,
  async run(ctx) {
    const { win, fixture } = ctx;
    const snapshot = () => win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
    const before = await snapshot();
    expect(before, 'no project is open');
    // Choosing what to edit is not timed, and the workspace save it sets off lands before the first edit.
    await win.getByRole('button', { name: 'Layers', exact: true }).first().click();
    await win.getByRole('treeitem', { name: 'Split hero' }).first().click();
    await showRailView(win, 'inspect');
    const field = win.getByRole('textbox', { name: 'Heading', exact: true }).first();
    await field.waitFor({ timeout: 15_000 });
    await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
    await ctx.mark('scenario.start', { scenario: 'edits' });
    const madeIn = (rev: number) => (r: PerfRecord) => r.proc === 'main' && r.attrs?.revision === rev && r.attrs?.ok === true;
    /** Once edit `k` is saved, until the file watch goes off (for it, or a save before it the system told of late). */
    const watchAfter = async (k: number) => {
      const saved = (await ctx.waitTrace((t) => !!t.first('controller.apply', madeIn(before.revision + k)), 60_000)).first(
        'controller.apply',
        madeIn(before.revision + k)
      );
      expect(saved, `edit ${k} of ${EDITS} was not saved`);
      await ctx.waitTrace((t) => !!t.first('controller.watchFired', inProc('main'), saved.t), WATCH_WAIT_MS);
    };
    for (let k = 1; k <= EDITS; k++) {
      await field.fill(editsHeading(ctx.iteration, k));
      await win.keyboard.press('Tab');
      // The next edit goes as the watch goes off for this save: when the reload of the project a save sets off starts.
      // The system tells of a save a moment or seconds after it (a fixed delay would miss it), or, on a busy machine,
      // not at all: then the next edit goes WATCH_WAIT_MS after the save.
      await watchAfter(k);
    }
    const last = editsHeading(ctx.iteration, EDITS);
    const target = before.revision + EDITS;
    await preview(win).getByRole('heading', { name: last, exact: true, level: 1 }).first().waitFor({ timeout: 60_000 });
    await ctx.waitTrace((t) => !!t.first('canvas.revisionApplied', atRevision(target)), 30_000);
    const after = await snapshot();
    expect(after && after.revision === target, `the ${EDITS} edits left the project at revision ${after?.revision}, not ${target}`);
    expect(
      findHeading(after.state.pages[fixture.homePageId], fixture.heroId)?.heading === last,
      'the project does not hold the last heading on the home hero'
    );
    const doc = join(ctx.projectDir, 'siteorigin', 'pages', `${fixture.homePageId}.json`);
    const text = existsSync(doc) ? readFileSync(doc, 'utf8') : '';
    expect(
      findHeading(text ? (JSON.parse(text) as unknown) : null, fixture.heroId)?.heading === last,
      'the home page’s document on disk does not hold the last heading on the home hero'
    );
    // A reload the last save sets off is counted with the edits.
    await sleep(ctx.settleMs);
    await ctx.mark('edits.outside', { scenario: 'edits', revision: target });
    // Changed outside the app as an editor saves a file: written beside it under a name of its own, then renamed over it
    // (a file renamed in from outside the watched folder is never told of on macOS). A busy machine can lose the
    // system's word of it: then it is saved again, as a person would, until the app takes it.
    const parts = text.split(JSON.stringify(last));
    expect(parts.length === 2, 'the home page’s document holds the last heading other than once');
    const outside = `${OUTSIDE_HEADING} ${ctx.iteration}`;
    const taken = (t: Trace) => !!t.first('controller.snapshotSent', atRevision(target + 1));
    for (let saves = 1; ; saves++) {
      const saving = `${doc}.${ctx.iteration}-${saves}.saving`;
      writeFileSync(saving, parts.join(JSON.stringify(outside)));
      renameSync(saving, doc);
      if (taken(await ctx.waitTrace(taken, OUTSIDE_WAIT_MS))) break;
      expect(
        saves < OUTSIDE_SAVES,
        `the change made outside the app was not taken, saved ${saves} times ${OUTSIDE_WAIT_MS / 1000} s apart`
      );
    }
    await preview(win).getByRole('heading', { name: outside, exact: true, level: 1 }).first().waitFor({ timeout: 60_000 });
    await ctx.waitTrace((t) => !!t.first('canvas.revisionApplied', atRevision(target + 1)), 30_000);
    const now = await snapshot();
    expect(
      now && now.revision === target + 1,
      `the change made outside the app left the project at revision ${now?.revision}, not ${target + 1}`
    );
    expect(
      findHeading(now.state.pages[fixture.homePageId], fixture.heroId)?.heading === outside,
      'the project does not hold the heading changed outside the app'
    );
    expect(
      now.history.canUndo && now.history.undoLabel === 'External change',
      `the change made outside the app is not the step Undo takes back (${now.history.undoLabel ?? 'nothing to undo'})`
    );
    await ctx.mark('scenario.end', { scenario: 'edits' });
    await ctx.waitTrace(
      (t) => !!t.first('scenario.end', forScenario('edits', 'renderer')) && !!t.first('scenario.end', forScenario('edits', 'main'))
    );
  },
  measure(trace) {
    const m = new Collector();
    const startMain = m.need('scenario.start (main)', trace.first('scenario.start', forScenario('edits', 'main')));
    const startRenderer = m.need('scenario.start (renderer)', trace.first('scenario.start', forScenario('edits', 'renderer')));
    const outMain = m.need('edits.outside (main)', trace.first('edits.outside', forScenario('edits', 'main')));
    const outRenderer = m.need('edits.outside (renderer)', trace.first('edits.outside', forScenario('edits', 'renderer')));
    const endMain = m.need('scenario.end (main)', trace.first('scenario.end', forScenario('edits', 'main')));
    const from = startMain?.t ?? Infinity;
    const to = outMain?.t ?? -Infinity;
    const target = outMain?.attrs?.revision;
    if (outMain && typeof target !== 'number') m.need('edits.outside (with the revision the edits left)', undefined);
    // Each edit by the revision it made: the edits made the EDITS revisions up to the one the outside mark names.
    const applies: Array<{ whole: number; own: number; check: number }> = [];
    if (typeof target === 'number')
      for (let rev = target - EDITS + 1; rev <= target; rev++) {
        const made = (r: PerfRecord) => r.proc === 'main' && r.attrs?.revision === rev && r.attrs?.ok === true;
        const whole = m.need(`controller.apply (revision ${rev})`, trace.first('controller.apply', made, from, to));
        const own = m.need(`session.apply (revision ${rev})`, trace.first('session.apply', made, from, to));
        // Reading the batch, done before it waits, is its own work too (session.apply's checkMs).
        if (whole && own) applies.push({ whole: whole.ms ?? NaN, own: own.ms ?? NaN, check: Number(own.attrs?.checkMs ?? 0) });
      }
    if (applies.length === EDITS) {
      // An edit's wait for its turn: its time in the main process less its own work, before it waited and once its turn came.
      const waits = applies.map((a) => a.whole - a.check - a.own);
      m.ms('edits.queueWait', median(waits.slice(1)));
      m.ms(
        'edits.queueWaitTotal',
        waits.reduce((n, w) => n + w, 0)
      );
      m.ms('edits.apply', median(applies.map((a) => a.whole)));
      m.ms('edits.sessionApply', median(applies.map((a) => a.own)));
    }
    const sentAt = trace
      .all('edit.requested', inProc('renderer'), startRenderer?.t ?? Infinity, outRenderer?.t ?? -Infinity)
      .map((r) => r.t);
    if (startRenderer && outRenderer && sentAt.length !== EDITS) m.need(`${EDITS} edit.requested (there were ${sentAt.length})`, undefined);
    else if (sentAt.length) m.ms('edits.sendGap', median(sentAt.slice(1).map((t, i) => t - sentAt[i])));
    m.count('edits.reloadFromDisk', trace.all('session.reloadFromDisk', inProc('main'), from, to).length);
    m.count('edits.reloadUnchanged', trace.all('session.reloadUnchanged', inProc('main'), from, to).length);
    const gained = (name: string) => counter(outMain, name) - counter(startMain, name);
    m.count('edits.filesRead', gained('files.read'));
    m.count('edits.docsRead', gained('docs.read'));
    m.count('edits.filesHashed', gained('files.hashed'));
    m.count('edits.durableWrites', gained('fs.durableWrites'));
    m.count('edits.fsyncs', gained('fs.fsyncs'));
    const sent = trace.all('controller.snapshotSent', inProc('main'), from, to);
    m.count('edits.snapshotsSent', sent.length);
    bytesSent(m, 'edits.snapshotBytes', sent);
    commits(m, trace, 'edits.rendererCommits', startRenderer, outRenderer);
    rendererWork(m, (metric) => `edits.${metric}`, startRenderer, outRenderer);
    m.ms('edits.mainStallMax', stallMax(trace, startMain, outMain));
    m.count('edits.watchFired', trace.all('controller.watchFired', inProc('main'), from, to).length);
    // Each save's wait for the preview to hold its updates, the page's catch-up with the save before included, and the
    // holds the preview never answered in time; then the preview's own counts over the edits.
    const holds = trace.all('runtime.hold', inProc('main'), from, to);
    if (startMain && outMain && holds.length !== EDITS) m.need(`${EDITS} runtime.hold (there were ${holds.length})`, undefined);
    else if (holds.length) {
      m.ms('edits.holdWait', median(holds.map((h) => h.ms ?? NaN)));
      m.ms(
        'edits.holdWaitTotal',
        holds.reduce((n, h) => n + (h.ms ?? NaN), 0)
      );
      m.count('edits.holdTimeouts', holds.filter((h) => h.attrs?.acked === false).length);
    }
    previewCounts(m, (metric) => `edits.${metric}`, startMain, outMain);
    // The last edit, from being sent to the canvas showing it, and how many of the edits' revisions the canvas showed.
    if (typeof target === 'number') {
      const lastSent = trace.all('edit.requested', inProc('renderer'), startRenderer?.t ?? Infinity, outRenderer?.t ?? -Infinity).at(-1);
      m.since(
        'edits.lastApplied',
        lastSent,
        m.need('canvas.revisionApplied (the last edit)', trace.first('canvas.revisionApplied', atRevision(target), lastSent?.t ?? Infinity))
      );
      const shown = new Set(
        trace
          .all(
            'canvas.revisionApplied',
            (r) => typeof r.attrs?.revision === 'number' && r.attrs.revision > target - EDITS && r.attrs.revision <= target,
            from,
            to
          )
          .map((r) => r.attrs!.revision)
      );
      m.count('edits.revisionsShown', shown.size);
    }
    // The change made outside the app, from the watch going off for it (when the system tells of a change is its own
    // affair) to the editor and the canvas being sent and showing it.
    const outRev = typeof target === 'number' ? target + 1 : NaN;
    const sentOut = m.need(
      'controller.snapshotSent (the change made outside)',
      trace.first('controller.snapshotSent', atRevision(outRev), to)
    );
    const fired = m.need(
      'controller.watchFired (for the change made outside)',
      trace.all('controller.watchFired', inProc('main'), to, sentOut?.t ?? -Infinity).at(-1)
    );
    m.since('edits.outsideSent', fired, sentOut);
    m.since(
      'edits.outsideApplied',
      fired,
      m.need('canvas.revisionApplied (the change made outside)', trace.first('canvas.revisionApplied', atRevision(outRev), to))
    );
    m.count('edits.outsideReloads', trace.all('session.reloadFromDisk', inProc('main'), to, endMain?.t ?? -Infinity).length);
    return m;
  }
};

// ---------------------------------------------------------------------------
// keptEdits
// ---------------------------------------------------------------------------

/** How many edits `keptEdits` makes, each followed by a pause. */
export const KEPT_EDITS = 8;
/** How long `keptEdits` pauses after the canvas shows each edit: an author looking at what they changed. */
export const KEPT_PAUSE_MS = 3000;
/** How long after its last edit the picture of the page as it ends up may take to be kept. */
const KEPT_LAST_MS = 30_000;
/** The `k`th of an iteration's edits in `keptEdits`. */
export const keptHeading = (iteration: number, k: number) => `Kept heading ${iteration}.${k}`;

/** The picture kept of the project at `dir` (src/main/kept-page-store.ts), as its files are in the profile. */
async function keptRecordOf(
  ctx: ScenarioContext,
  dir: string
): Promise<{
  record: { page?: { token?: string; route?: string }; inputs?: Record<string, { hash?: string }> } | null;
  picture: Buffer | null;
}> {
  const userData = await ctx.app.evaluate(({ app }) => app.getPath('userData'));
  const key = createHash('sha256').update(`kept-page\n${dir}`).digest('hex').slice(0, 40);
  const at = (ext: string) => join(userData, 'kept-pages', `${key}.${ext}`);
  return {
    record: existsSync(at('json')) ? (JSON.parse(readFileSync(at('json'), 'utf8')) as never) : null,
    picture: existsSync(at('pic')) ? readFileSync(at('pic')) : null
  };
}

/**
 * The edits of `keptEdits` (and its memory twin): the home hero's Heading changed KEPT_EDITS times in the Inspector, each
 * once the canvas shows the one before and the author has paused KEPT_PAUSE_MS on it; then the wait for the picture of
 * the page as the edits left it. Checks that each edit landed, and that the picture kept is of the page's file as it is
 * on disk now, with the bytes its record names: what the next opening would show.
 */
async function keptEditRun(ctx: ScenarioContext, field: Locator, before: number, mark: (name: string, attrs: PerfAttrs) => Promise<void>) {
  const { win, fixture } = ctx;
  for (let k = 1; k <= KEPT_EDITS; k++) {
    const heading = keptHeading(ctx.iteration, k);
    await field.fill(heading);
    await win.keyboard.press('Tab');
    await preview(win).getByRole('heading', { name: heading, exact: true, level: 1 }).first().waitFor({ timeout: 60_000 });
    const shown = (t: Trace) =>
      t.first('canvas.revisionApplied', atRevision(before + k)) ??
      t.first('canvas.ready', (r) => homeReady(fixture)(r) && r.attrs?.revision === before + k);
    expect(shown(await ctx.waitTrace((t) => !!shown(t), 30_000)), `the canvas never reported edit ${k} applied`);
    await sleep(KEPT_PAUSE_MS);
  }
  const target = before + KEPT_EDITS;
  await mark('keptEdits.edited', { scenario: 'keptEdits', revision: target });
  const kept = (t: Trace) => t.first('kept.kept', atRevision(target)) ?? t.first('kept.current', atRevision(target));
  expect(
    kept(await ctx.waitTrace((t) => !!kept(t), KEPT_LAST_MS)),
    `no picture of the page at revision ${target} was kept within ${KEPT_LAST_MS / 1000} s of the last edit`
  );
  const after = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
  expect(after && after.revision === target, `the edits left the project at revision ${after?.revision}, not ${target}`);
  const last = keptHeading(ctx.iteration, KEPT_EDITS);
  expect(
    findHeading(after.state.pages[fixture.homePageId], fixture.heroId)?.heading === last,
    'the project does not hold the last heading on the home hero'
  );
  const rel = `siteorigin/pages/${fixture.homePageId}.json`;
  const doc = readFileSync(join(ctx.projectDir, ...rel.split('/')));
  expect(
    findHeading(JSON.parse(doc.toString('utf8')) as unknown, fixture.heroId)?.heading === last,
    'the home page’s document on disk does not hold the last heading on the home hero'
  );
  const { record, picture } = await keptRecordOf(ctx, ctx.projectDir);
  expect(record && picture, 'no picture is kept for the project');
  expect(record.page?.route === fixture.homeRoute, `the picture kept is of ${record.page?.route}, not the home page`);
  expect(
    record.inputs?.[rel]?.hash === createHash('sha256').update(doc).digest('hex'),
    'the picture kept is not of the home page’s document as it is on disk'
  );
  expect(record.page?.token === createHash('sha256').update(picture).digest('hex'), 'the picture kept is not the one its record names');
}

/** The hero chosen in Layers with its Heading in the Inspector, and the workspace save that sets off landed. */
async function keptHeadingField(ctx: ScenarioContext): Promise<Locator> {
  const { win } = ctx;
  const hero = win.getByRole('treeitem', { name: HERO_NAME }).first();
  if (!(await hero.isVisible())) await win.getByRole('button', { name: 'Layers', exact: true }).first().click();
  await hero.click();
  await showRailView(win, 'inspect');
  const field = win.getByRole('textbox', { name: 'Heading', exact: true }).first();
  await field.waitFor({ timeout: 15_000 });
  await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
  return field;
}

/** The picture the opening asked for (of the page as it opened) done, or 10 s gone, so none of its work is the edits'. */
async function keptOpeningDone(ctx: ScenarioContext) {
  await ctx.waitTrace((t) => {
    const ready = t.all('canvas.ready', inProc('renderer')).at(-1);
    return !!ready && !!t.first('kept.take', inProc('main'), ready.t);
  }, 10_000);
}

export const keptEdits: Scenario = {
  name: 'keptEdits',
  after: 'open',
  description: `Change the home hero’s Heading in the Inspector ${KEPT_EDITS} times, pausing ${KEPT_PAUSE_MS / 1000} s on each once the canvas shows it, then wait for the page as the edits left it to be pictured for the next opening: the pictures the app takes meanwhile, their hidden windows, the files they look at and read, and the main process's stalls.`,
  async run(ctx) {
    const field = await keptHeadingField(ctx);
    await keptOpeningDone(ctx);
    const before = await ctx.win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
    expect(before, 'no project is open');
    await ctx.mark('scenario.start', { scenario: 'keptEdits' });
    await keptEditRun(ctx, field, before.revision, (name, attrs) => ctx.mark(name, attrs));
    await sleep(ctx.settleMs);
    await ctx.mark('scenario.end', { scenario: 'keptEdits' });
    await ctx.waitTrace(
      (t) => !!t.first('scenario.end', forScenario('keptEdits', 'renderer')) && !!t.first('scenario.end', forScenario('keptEdits', 'main'))
    );
  },
  measure(trace) {
    const m = new Collector();
    const name = (metric: string) => `keptEdits.${metric}`;
    const start = m.need('scenario.start (main)', trace.first('scenario.start', forScenario('keptEdits', 'main')));
    const edited = m.need('keptEdits.edited (main)', trace.first('keptEdits.edited', forScenario('keptEdits', 'main')));
    const end = m.need('scenario.end (main)', trace.first('scenario.end', forScenario('keptEdits', 'main')));
    const from = start?.t ?? Infinity;
    const to = end?.t ?? -Infinity;
    const target = edited?.attrs?.revision;
    const gained = (counterName: string) => counter(end, counterName) - counter(start, counterName);
    // What the editor asked for, what was begun, photographed and kept, and the hidden windows made for it.
    m.count(name('wants'), gained('kept.wants'));
    const takes = trace.all('kept.take', inProc('main'), from, to);
    m.count(name('takes'), takes.length);
    m.count(name('shots'), gained('kept.shots'));
    const keptMarks = trace.all('kept.kept', inProc('main'), from, to);
    m.count(name('kept'), keptMarks.length);
    m.count(name('found'), trace.all('kept.current', inProc('main'), from, to).length);
    m.count(name('windows'), gained('hiddenPage.windows'));
    // The files every take looked at and read, by what it gained while it ran (its own work, and anything at once).
    const inTakes = (c: string) => takes.reduce((n, t) => n + (t.dc?.[c] ?? 0), 0);
    m.count(name('takeStats'), inTakes('files.stats'));
    m.count(name('takeReads'), inTakes('files.read') + inTakes('export.filesRead'));
    m.count(name('takeBytesRead'), inTakes('export.bytesRead'), 'bytes');
    m.count(name('takeHashed'), inTakes('files.hashed'));
    // The whole window's, edits included.
    m.count(name('fileStats'), gained('files.stats'));
    m.count(name('filesRead'), gained('files.read') + gained('export.filesRead'));
    m.ms(name('take'), takes.length ? median(takes.map((t) => t.ms ?? NaN)) : 0);
    const shoots = trace.all('kept.shoot', inProc('main'), from, to);
    m.ms(name('shoot'), shoots.length ? median(shoots.map((t) => t.ms ?? NaN)) : 0);
    const inputs = trace.all('kept.inputs', inProc('main'), from, to);
    m.ms(name('inputs'), inputs.length ? median(inputs.map((t) => t.ms ?? NaN)) : 0);
    m.ms(
      name('takeTotal'),
      takes.reduce((n, t) => n + (t.ms ?? NaN), 0)
    );
    // The picture of the page as the edits left it, from the last edit showing on the canvas.
    if (edited && typeof target !== 'number') m.need('keptEdits.edited (with the revision the edits left)', undefined);
    const rev = typeof target === 'number' ? target : NaN;
    const lastShown = m.need(
      'canvas.revisionApplied (the last edit)',
      trace.first('canvas.revisionApplied', atRevision(rev)) ??
        trace.first('canvas.ready', (r) => r.proc === 'renderer' && r.attrs?.revision === rev)
    );
    m.since(
      name('lastKept'),
      lastShown,
      m.need(
        'kept.kept (the last edit)',
        trace.first('kept.kept', atRevision(rev), from, to) ?? trace.first('kept.current', atRevision(rev), from, to)
      )
    );
    // Each edit from being sent to the canvas showing it: the edits must not wait on the pictures.
    const sent = trace.all('edit.requested', inProc('renderer'), from, edited?.t ?? -Infinity);
    if (start && edited && sent.length !== KEPT_EDITS) m.need(`${KEPT_EDITS} edit.requested (there were ${sent.length})`, undefined);
    const applied = sent.map((s) => {
      const r = typeof s.attrs?.revision === 'number' ? s.attrs.revision + 1 : NaN;
      return trace.first('canvas.revisionApplied', atRevision(r), s.t)?.t ?? NaN;
    });
    if (sent.length) m.ms(name('previewApplied'), median(applied.map((t, i) => t - sent[i].t)));
    const stalls = trace.all('main.stall', inProc('main'), from, to);
    m.count(name('mainStalls'), stalls.length);
    m.ms(
      name('mainStallTotal'),
      stalls.reduce((n, s) => n + (s.ms ?? 0), 0)
    );
    m.ms(name('mainStallMax'), stallMax(trace, start, end));
    return m;
  }
};

/** CPU time of the processes Electron reports. A new renderer (the hidden camera) starts at zero. Never subtract
 * across a process exit: its last reading, and therefore the total, would be missing. */
async function cpuReading({ app, win }: ScenarioContext) {
  const { main, editor, rows } = await app.evaluate(
    ({ app, BrowserWindow }, url) => ({
      main: process.pid,
      editor: BrowserWindow.getAllWindows()
        .find((w) => w.webContents.getURL() === url)
        ?.webContents.getOSProcessId(),
      rows: app.getAppMetrics().map((p) => ({ pid: p.pid, created: p.creationTime, seconds: p.cpu.cumulativeCPUUsage }))
    }),
    win.url()
  );
  const processes = new Map<string, number>();
  for (const { pid, created, seconds } of rows) {
    expect(typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0, 'Electron did not report cumulative CPU time');
    processes.set(`${pid}@${created}`, seconds * 1000);
  }
  const role = (id: number | undefined) => {
    const row = rows.find((p) => p.pid === id);
    expect(row, 'Electron did not report the main process or editor renderer');
    return `${row.pid}@${row.created}`;
  };
  return { main: role(main), editor: role(editor), processes };
}

type CpuReading = Awaited<ReturnType<typeof cpuReading>>;

export function cpuDelta(before: CpuReading, after: CpuReading) {
  expect(before.main === after.main && before.editor === after.editor, 'the editor changed processes during a CPU reading');
  for (const [key, ms] of before.processes) {
    const now = after.processes.get(key);
    expect(now !== undefined && now >= ms, 'a measured process exited or its CPU counter went backwards');
  }
  const used = (key: string) => after.processes.get(key)! - (before.processes.get(key) ?? 0);
  return { main: used(after.main), editor: used(after.editor), total: [...after.processes.keys()].reduce((sum, k) => sum + used(k), 0) };
}

export const editingResources: Scenario = {
  name: 'editingResources',
  after: 'open',
  memory: true,
  description: 'CPU time with the Inspector idle and through a run of edits and their pictures, then the memory held at rest.',
  async run(ctx) {
    const probe = ctx.memory;
    if (!probe) throw new Error('editingResources was run without a memory probe');
    const field = await keptHeadingField(ctx);
    await keptOpeningDone(ctx);
    const before = await snapshotOf(ctx.win);
    expect(before, 'no project is open');
    // Leave the opening's work (including the preview server's idle collection) out of both windows.
    await sleep(4000);
    const scenario = 'editingResources';
    await ctx.mark('scenario.start', { scenario });
    const start = await cpuReading(ctx);
    await sleep(8000);
    const idle = await cpuReading(ctx);
    await ctx.mark('editingResources.idle', { scenario, ...cpuDelta(start, idle) });
    await keptEditRun(ctx, field, before.revision, async () => undefined);
    await sleep(ctx.settleMs);
    await ctx.mark('scenario.end', { scenario, ...cpuDelta(idle, await cpuReading(ctx)) });
    // No memory probes or forced collections inside either CPU window.
    await probe.rest('edited');
  },
  measure(trace, _fixture, readings = []) {
    const m = new Collector();
    const name = 'editingResources';
    const mark = (at: string) => m.need(at, trace.first(at, forScenario(name, 'main')));
    const start = mark('scenario.start');
    const idle = mark('editingResources.idle');
    const end = mark('scenario.end');
    for (const [phase, at] of [
      ['idle', idle],
      ['editing', end]
    ] as const) {
      if (!at) continue;
      for (const role of ['main', 'editor', 'total'] as const) {
        const ms = at.attrs?.[role];
        m.ms(`${name}.${phase}.${role}`, typeof ms === 'number' && ms >= 0 ? ms : NaN);
      }
    }
    m.since(`${name}.idleElapsed`, start, idle);
    m.since(`${name}.editingElapsed`, idle, end);
    const from = idle?.t ?? Infinity;
    const to = end?.t ?? -Infinity;
    const sent = trace.all('edit.requested', inProc('renderer'), from, to);
    if (sent.length !== KEPT_EDITS) m.need(`${KEPT_EDITS} edit requests`, undefined);
    const applied = sent.map((s) => {
      const rev = Number(s.attrs?.revision) + 1;
      const shown = m.need(`canvas revision ${rev}`, trace.first('canvas.revisionApplied', atRevision(rev), s.t, to));
      m.need(`picture of revision ${rev}`, trace.first('kept.kept', atRevision(rev), s.t, to));
      return shown ? shown.t - s.t : NaN;
    });
    m.ms(`${name}.previewApplied`, median(applied));
    m.ms(`${name}.mainStallMax`, stallMax(trace, idle, end));
    m.ms(`${name}.shoot`, median(trace.all('kept.shoot', inProc('main'), from, to).map((r) => r.ms ?? NaN)));
    for (const c of ['kept.shots', 'hiddenPage.windows']) m.count(`${name}.${c}`, counter(end, c) - counter(idle, c));
    readingMetrics(
      m,
      'edited',
      readings.find((r) => r.label === 'edited' && r.kind === 'rest')
    );
    return m;
  }
};

/** The readings `keptEditsMemory` takes: at rest with the project open, the peak over the edits, and at rest after them. */
export const KEPT_MEMORY_READINGS = [
  ['canvas', 'rest'],
  ['keptEdits', 'peak'],
  ['keptEdited', 'rest']
] as const;

export const keptEditsMemory: Scenario = {
  name: 'keptEditsMemory',
  after: 'launch',
  memory: true,
  deadlineMs: 10 * 60_000,
  description: `The memory of every process of the app with the fixture open, its peak over the ${KEPT_EDITS} paused edits of keptEdits and the pictures they set off, and at rest once the last is kept.`,
  async run(ctx) {
    const { fixture } = ctx;
    const probe = ctx.memory;
    if (!probe) throw new Error('keptEditsMemory was run without a memory probe');
    const wait = ctx.restoredAt + FILES_SETTLE_MS - Date.now();
    if (wait > 0) await sleep(wait);
    await openFromWelcome(ctx);
    const ready = (t: Trace) => {
      const asked = t.first('open.requested', inProc('renderer'));
      return asked ? t.first('canvas.ready', homeReady(fixture), asked.t) : undefined;
    };
    expect(ready(await ctx.waitTrace((t) => !!ready(t), 15_000)), 'the canvas never reported the home page ready to edit');
    await checkOpened(ctx);
    const field = await keptHeadingField(ctx);
    await keptOpeningDone(ctx);
    await probe.rest('canvas');
    const before = await ctx.win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
    expect(before, 'no project is open');
    await probe.peak('keptEdits', () => keptEditRun(ctx, field, before.revision, async () => undefined));
    await probe.rest('keptEdited');
  },
  measure(_trace, _fixture, readings = []) {
    const m = new Collector();
    for (const [label, kind] of KEPT_MEMORY_READINGS)
      readingMetrics(
        m,
        label,
        readings.find((r) => r.label === label && r.kind === kind)
      );
    return m;
  }
};

// ---------------------------------------------------------------------------
// batch
// ---------------------------------------------------------------------------

/** How many operations the `batch` scenario's one change makes: the most one apply_operations call may carry. */
export const BATCH_OPERATIONS = 30;
/** What is asked, in Edit mode on the home page, and the scripted model's answer once its change has landed. */
export const BATCH_REQUEST = 'Rewrite the wording of every section on this page.';
export const BATCH_REPLY = 'Rewrote the wording of every section on the home page.';

/** The text properties the batch rewrites: each placement's own string properties on the page, in document order. */
export function batchTargets(state: ProjectState, pageId: string): Array<{ nodeId: string; prop: string }> {
  const out: Array<{ nodeId: string; prop: string }> = [];
  for (const node of Object.values(state.pages[pageId]?.nodes ?? {})) {
    if (node.kind !== 'instance') continue;
    const props = state.components[node.definitionId]?.properties ?? {};
    for (const [prop, value] of Object.entries(node.props))
      if (typeof value === 'string' && props[prop]?.type === 'string') out.push({ nodeId: node.id, prop });
  }
  return out;
}

/**
 * The batch: BATCH_OPERATIONS `instance.setProp` operations over the page's text properties in turn (one set twice
 * keeps its later text), and the text each property holds once it has landed, by `nodeId:prop`.
 */
export function batchOperations(
  state: ProjectState,
  pageId: string,
  iteration: number | string
): { operations: Array<Record<string, unknown>>; final: Map<string, string> } {
  const targets = batchTargets(state, pageId);
  const operations: Array<Record<string, unknown>> = [];
  const final = new Map<string, string>();
  for (let k = 0; targets.length && k < BATCH_OPERATIONS; k++) {
    const { nodeId, prop } = targets[k % targets.length];
    const value = `Batch ${iteration}.${k}`;
    operations.push({ type: 'instance.setProp', owner: { kind: 'page', id: pageId }, nodeId, prop, value });
    final.set(`${nodeId}:${prop}`, value);
  }
  return { operations, final };
}

/** Whether `page` (a page's document, as the project holds it or as saved) holds every text of `final`. */
function holdsBatch(page: unknown, final: Map<string, string>): boolean {
  const nodes = (page as { nodes?: Record<string, { props?: Record<string, unknown> }> } | null)?.nodes ?? {};
  return [...final].every(([key, value]) => {
    const [nodeId, prop] = key.split(':');
    return Object.hasOwn(nodes, nodeId) && nodes[nodeId].props?.[prop] === value;
  });
}

export const batch: Scenario = {
  name: 'batch',
  after: 'open',
  description:
    'In the AI panel, in Edit mode on the home page, ask for a change the scripted model makes as one apply_operations call of 30 operations, and wait for the preview to show it and the request to end.',
  async run(ctx) {
    const { win, fixture } = ctx;
    const server = await new MockOpenAIServer().start();
    try {
      // The scripted model, in native tool mode; untimed, as is the reload that takes the setting.
      await win.evaluate(
        (url) =>
          (globalThis as unknown as EditorPage).builder.app.setSettings({
            ai: {
              provider: 'local',
              models: { local: 'test-model' },
              local: { baseURL: url, allowRemote: false, toolMode: 'native', contextWindow: 131_072 }
            }
          } as never),
        server.baseURL
      );
      await win.reload();
      await win.locator('.editor').waitFor({ timeout: 60_000 });
      await preview(win).locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 60_000 });
      await showAi(win);
      await composer(win).waitFor({ timeout: 15_000 });
      // An edit, limited to the page: the run checks each batch against what the page may change.
      const asking = win.getByRole('button', { name: /^What your next message does: Ask/ });
      if (await asking.count()) {
        await asking.first().click();
        await win.getByRole('menuitemradio', { name: /^Edit/ }).click();
      }
      const before = await snapshotOf(win);
      expect(before, 'no project is open');
      await win
        .getByRole('button', { name: /^What the AI may change: / })
        .first()
        .click();
      await win
        .getByRole('menuitemradio', { name: /^This page/ })
        .or(win.getByRole('menuitem', { name: /^This page/ }))
        .first()
        .click();
      const title = before.state.pages[fixture.homePageId].title;
      expect(
        await win.getByRole('button', { name: `What the AI may change: ${title}`, exact: true }).count(),
        'the request is not limited to the home page'
      );
      const { operations, final } = batchOperations(before.state, fixture.homePageId, ctx.iteration);
      expect(
        operations.length === BATCH_OPERATIONS && final.size > BATCH_OPERATIONS / 2,
        `the home page has ${final.size} text properties to rewrite, too few for a batch of ${BATCH_OPERATIONS}`
      );
      const heroHeading = final.get(`${fixture.heroId}:heading`);
      expect(heroHeading, 'the batch does not rewrite the home hero’s heading');
      server.script(toolCallReply('apply_operations', { expectedRevision: before.revision, operations }));
      server.respond = () => textReply(BATCH_REPLY);
      await composer(win).fill(BATCH_REQUEST);
      // Choosing the mode and the scope saves the workspace 300 ms later: that lands before the request is sent.
      await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
      await ctx.mark('scenario.start', { scenario: 'batch' });
      await win.keyboard.press('Enter');
      await preview(win).getByRole('heading', { name: heroHeading, exact: true, level: 1 }).first().waitFor({ timeout: 120_000 });
      await win.waitForFunction(
        (reply) => {
          const doc = (globalThis as unknown as DomPage).document;
          return (
            !doc.querySelector('.run-strip') && ([...doc.querySelectorAll('.chat-log .msg-ai')].at(-1)?.textContent ?? '').includes(reply)
          );
        },
        BATCH_REPLY,
        { timeout: 120_000 }
      );
      const after = await snapshotOf(win);
      expect(
        after && after.revision === before.revision + 1,
        `the request left the project at revision ${after?.revision}, not ${before.revision + 1}`
      );
      expect(
        holdsBatch(after.state.pages[fixture.homePageId], final),
        'the project does not hold every text the batch wrote on the home page'
      );
      const doc = join(ctx.projectDir, 'siteorigin', 'pages', `${fixture.homePageId}.json`);
      expect(
        holdsBatch(existsSync(doc) ? JSON.parse(readFileSync(doc, 'utf8')) : null, final),
        'the home page’s document on disk does not hold every text the batch wrote'
      );
      const applied = await ctx.waitTrace((t) => !!t.first('canvas.revisionApplied', atRevision(after.revision)), 30_000);
      expect(applied.first('canvas.revisionApplied', atRevision(after.revision)), 'the canvas never reported the batch applied');
      await sleep(ctx.settleMs);
      await ctx.mark('scenario.end', { scenario: 'batch' });
      await ctx.waitTrace(
        (t) => !!t.first('scenario.end', forScenario('batch', 'renderer')) && !!t.first('scenario.end', forScenario('batch', 'main'))
      );
    } finally {
      await server.stop();
    }
  },
  measure(trace) {
    const m = new Collector();
    const begin = m.need('scenario.start (main)', trace.first('scenario.start', forScenario('batch', 'main')));
    const end = m.need('scenario.end (main)', trace.first('scenario.end', forScenario('batch', 'main')));
    const from = begin?.t ?? Infinity;
    const to = end?.t ?? -Infinity;
    m.span('batch.beginRun', m.need('session.beginRun', trace.first('session.beginRun', inProc('main'), from, to)));
    // The batch's own apply: the one that moved the project.
    const applied = m.need(
      'session.apply (the batch)',
      trace.first('session.apply', (r) => r.proc === 'main' && r.attrs?.ok === true, from, to)
    );
    const start = applied ? applied.t - (applied.ms ?? 0) : Infinity;
    const until = applied?.t ?? -Infinity;
    const inApply = (name: string) => m.need(name, trace.first(name, inProc('main'), start, until));
    // What the run checks before it hands the batch to the project: Developer mode's copies and the request's reach.
    const checks = [
      ...trace.all('agent.devModeCheck', inProc('main'), from, start),
      ...trace.all('agent.authorityCheck', inProc('main'), from, start)
    ];
    m.need('agent.authorityCheck', trace.first('agent.authorityCheck', inProc('main'), from, start));
    m.ms(
      'batch.checks',
      checks.reduce((n, r) => n + (r.ms ?? NaN), 0)
    );
    m.span('batch.sessionApply', applied);
    m.span('batch.applyOperations', inApply('session.applyOperations'));
    m.span('batch.validate', inApply('session.validateState'));
    generation(m, trace, 'batch', start, until);
    m.span('batch.changedDocs', inApply('session.changedDocs'));
    m.span('batch.persist', inApply('session.persist'));
    m.span('batch.publish', inApply('session.publish'));
    // The run's recovery marker, written as it starts and again with each batch: every document hashed each time.
    const markers = trace.all('session.runMarker', inProc('main'), from, to);
    m.need('session.runMarker', markers[0]);
    m.ms(
      'batch.runMarker',
      markers.reduce((n, r) => n + (r.ms ?? NaN), 0)
    );
    m.count('batch.runMarkers', markers.length);
    m.count('batch.runDocsHashed', counter(end, 'run.docsHashed') - counter(begin, 'run.docsHashed'));
    m.count('batch.docsCopied', delta(applied, 'apply.docsCopied'));
    m.count('batch.docsSerialized', delta(applied, 'docs.serialized'));
    m.count('batch.durableWrites', delta(applied, 'fs.durableWrites'));
    m.count('batch.fsyncs', delta(applied, 'fs.fsyncs'));
    const revision = typeof applied?.attrs?.revision === 'number' ? applied.attrs.revision : NaN;
    const shown = m.need('canvas.revisionApplied', trace.first('canvas.revisionApplied', atRevision(revision), from));
    m.since('batch.previewApplied', begin, shown);
    // What the editor was sent over the whole run (#967): the run going busy and idle, and the batch's change.
    const sent = trace.all('controller.snapshotSent', inProc('main'), from, to);
    m.count('batch.snapshotsSent', sent.length);
    bytesSent(m, 'batch.snapshotBytes', sent);
    m.ms('batch.mainStallMax', stallMax(trace, begin, shown));
    return m;
  }
};

// ---------------------------------------------------------------------------
// panels
// ---------------------------------------------------------------------------

/** The sidebar views, their workspaces, the AI column and the two dock panels (lib/perf-panels.tsx). */
export const PANELS = [
  'pages',
  'posts',
  'layers',
  'insert',
  'components',
  'assets',
  'seo',
  'site',
  'postWriter',
  'seoView',
  'siteSettings',
  'chat',
  'inspect',
  'styles'
] as const;
/** Keep just Site styles on screen during selection, so even the Inspector is hidden. Show the Inspector for the edit. */
export const SHOWN_PANELS = { click: 'styles', edit: 'inspect' } as const;
/** The placement the canvas click selects, as the canvas, Layers and the Inspector name it. */
const HERO_NAME = 'Split hero';
/** The canvas's toolbar for what is selected, which names it. */
const heroChip = (win: Page) => win.getByRole('toolbar', { name: `${HERO_NAME} actions`, exact: true });
/** The Inspector's name for what is selected. */
const inspectorName = (win: Page) => win.locator('#dock-panel-inspect .insp-name h3');

/** Each panel's renders and render time between two editor marks; missing when the editor never counted the panel. */
function perPanel(m: Collector, prefix: string, shown: string, from: PerfRecord | undefined, to: PerfRecord | undefined) {
  if (!from || !to) return;
  if (trackless(from) || trackless(to)) return void m.need(`${prefix} (the editor did not count component renders)`, undefined);
  let hiddenMs = 0;
  let hiddenRenders = 0;
  for (const id of PANELS) {
    const renders = `panel.${id}.renders`;
    const time = `panel.${id}.renderMs`;
    if (from.c?.[renders] === undefined || to.c?.[time] === undefined) {
      m.need(`${prefix} (the ${id} panel was not mounted)`, undefined);
      continue;
    }
    const n = counter(to, renders) - counter(from, renders);
    const ms = counter(to, time) - counter(from, time);
    m.count(`${prefix}.renders.${id}`, n);
    m.ms(`${prefix}.renderMs.${id}`, ms);
    if (id !== shown) {
      hiddenRenders += n;
      hiddenMs += ms;
    }
  }
  m.count(`${prefix}.hiddenRenders`, hiddenRenders);
  m.ms(`${prefix}.hiddenRenderMs`, hiddenMs);
  m.count(`${prefix}.renders`, counter(to, 'react.renders') - counter(from, 'react.renders'));
}
const trackless = (r: PerfRecord) => r.c?.['react.renders'] === undefined;
const atPhase =
  (phase: string, scenario = 'panels') =>
  (r: PerfRecord): boolean =>
    r.proc === 'renderer' && r.attrs?.scenario === scenario && r.attrs?.phase === phase;

/** Where every sidebar view's and dock panel's content is held. */
const PANEL_HOLDERS = '#editor-sidebar .side-panel-view, #editor-dock > .dock-panel, #editor-ai .ai-column-body';
type PanelHolder = { firstElementChild: Record<string, unknown> | null };
/** Tags each panel's content, so `panelsKept` can tell the same elements from new copies; whether each had content. */
const tagPanels = (win: Page): Promise<boolean[]> =>
  win
    .locator(PANEL_HOLDERS)
    .evaluateAll((els) =>
      els.map(
        (el) => !!(el as unknown as PanelHolder).firstElementChild && ((el as unknown as PanelHolder).firstElementChild!.__perfKept = true)
      )
    );
/** Whether each panel's content is still the element `tagPanels` tagged. */
const panelsKept = (win: Page): Promise<boolean[]> =>
  win.locator(PANEL_HOLDERS).evaluateAll((els) => els.map((el) => (el as unknown as PanelHolder).firstElementChild?.__perfKept === true));

/**
 * The two windows `panels` times, for `scenario`: from `scenario.start`, a click on the home hero on the canvas (the
 * dock on Site styles, so the Inspector is hidden too) to the selection shown, then, with the Inspector shown (between the
 * windows, in neither), its Heading changed to `heading` there, to the preview showing it; ends at `scenario.end`.
 */
async function clickThenEdit(ctx: ScenarioContext, scenario: string, before: ProjectSnapshot, heading: string): Promise<void> {
  const { win, fixture } = ctx;
  const shownHeading = findHeading(before.state.pages[fixture.homePageId], fixture.heroId)?.heading ?? fixture.heading;
  await ctx.mark('scenario.start', { scenario });
  // A click on the canvas selects the hero, as the canvas's selection toolbar shows.
  await preview(win).getByRole('heading', { name: shownHeading, exact: true, level: 1 }).first().click();
  await heroChip(win).waitFor({ timeout: 30_000 });
  await ctx.waitTrace(
    (t) => !!t.first('renderer.selectionCommit', (r) => r.attrs?.selected === true, forScenarioStart(t, scenario)),
    15_000
  );
  await sleep(ctx.settleMs);
  await ctx.mark('scenario.phase', { scenario, phase: 'clicked' });
  // Not timed: the Inspector, hidden through the click, shows the hero as soon as it is shown again.
  await showRailView(win, 'inspect');
  await win.locator('#dock-panel-inspect').waitFor({ state: 'visible', timeout: 15_000 });
  const named = (await inspectorName(win).first().textContent())?.trim();
  expect(
    named === HERO_NAME,
    `the Inspector, shown again, names ${named ? `“${named}”` : 'nothing'}, not the ${HERO_NAME} the canvas selected`
  );
  await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
  await ctx.mark('scenario.phase', { scenario, phase: 'edit' });
  // One property changed in the Inspector, to the preview showing it.
  const field = win.getByRole('textbox', { name: 'Heading', exact: true }).first();
  await field.waitFor({ timeout: 15_000 });
  await field.fill(heading);
  await win.keyboard.press('Tab');
  await preview(win).getByRole('heading', { name: heading, exact: true, level: 1 }).first().waitFor({ timeout: 60_000 });
  const target = before.revision + 1;
  await ctx.waitTrace((t) => !!t.first('canvas.revisionApplied', atRevision(target)), 30_000);
  const after = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
  expect(after && after.revision === target, `the edit left the project at revision ${after?.revision}, not ${target}`);
  expect(
    findHeading(after.state.pages[fixture.homePageId], fixture.heroId)?.heading === heading,
    'the project does not hold the new heading on the home hero'
  );
  const doc = join(ctx.projectDir, 'siteorigin', 'pages', `${fixture.homePageId}.json`);
  const saved = existsSync(doc) ? (JSON.parse(readFileSync(doc, 'utf8')) as unknown) : null;
  expect(
    findHeading(saved, fixture.heroId)?.heading === heading,
    'the home page’s document on disk does not hold the new heading on the home hero'
  );
  await sleep(ctx.settleMs);
  await ctx.mark('scenario.end', { scenario });
  await ctx.waitTrace(
    (t) => !!t.first('scenario.end', forScenario(scenario, 'renderer')) && !!t.first('scenario.end', forScenario(scenario, 'main'))
  );
}

/** `clickThenEdit`'s metrics, named `<scenario>.click.*` and `<scenario>.edit.*`, and its window marks. */
function measureClickThenEdit(trace: Trace, scenario: string) {
  const m = new Collector();
  const begin = m.need('scenario.start (renderer)', trace.first('scenario.start', forScenario(scenario, 'renderer')));
  const clicked = m.need('scenario.phase clicked (renderer)', trace.first('scenario.phase', atPhase('clicked', scenario)));
  const editing = m.need('scenario.phase edit (renderer)', trace.first('scenario.phase', atPhase('edit', scenario)));
  const end = m.need('scenario.end (renderer)', trace.first('scenario.end', forScenario(scenario, 'renderer')));
  // The click: from the canvas telling the editor of it to the commit that shows the selection.
  const select = m.need('canvas.select', trace.first('canvas.select', inProc('renderer'), begin?.t ?? Infinity, clicked?.t));
  const shown = m.need(
    'renderer.selectionCommit',
    trace.first('renderer.selectionCommit', (r) => r.proc === 'renderer' && r.attrs?.selected === true, select?.t ?? Infinity, clicked?.t)
  );
  m.since(`${scenario}.click.commit`, select, shown);
  perPanel(m, `${scenario}.click`, SHOWN_PANELS.click, begin, clicked);
  commits(m, trace, `${scenario}.click.rendererCommits`, begin, clicked);
  // The edit: from the editor receiving the edited project to the commit that shows it.
  const req = m.need('edit.requested', trace.first('edit.requested', inProc('renderer'), editing?.t ?? Infinity, end?.t));
  const target = typeof req?.attrs?.revision === 'number' ? req.attrs.revision + 1 : NaN;
  const at = req?.t ?? Infinity;
  const received = m.need('renderer.snapshotReceived', trace.first('renderer.snapshotReceived', atRevision(target), at));
  const committed = m.need('renderer.commit', trace.first('renderer.commit', atRevision(target), at));
  m.since(`${scenario}.edit.commit`, received, committed);
  m.since(`${scenario}.edit.rendererCommit`, req, committed);
  perPanel(m, `${scenario}.edit`, SHOWN_PANELS.edit, editing, end);
  commits(m, trace, `${scenario}.edit.rendererCommits`, editing, end);
  return {
    m,
    windows: { click: [begin, clicked], edit: [editing, end] } as Record<'click' | 'edit', [PerfRecord | undefined, PerfRecord | undefined]>
  };
}

/** The sidebar's views and the dock's, each as its rail button chooses it (the right rail's for the dock, #2965), in the order `showEveryPanel` shows them. */
const EVERY_PANEL = [
  ...(['posts', 'layers', 'insert', 'components', 'assets', 'site', 'seo', 'pages'] as const).map((id) => ({
    id,
    trigger: `.rail [data-rail="${id}"]`,
    shown: id === 'seo' ? '.seo-view-holder:not([hidden]) .seo-view' : '#editor-sidebar .side-panel-view:not([hidden]) > *'
  })),
  // The AI has a column of its own (#2895), shown by the right rail's AI button.
  { id: 'chat' as const, trigger: '.rail-right [data-rail="ai"]', shown: '#editor-ai .ai-column-body > *' },
  ...(['inspect', 'styles'] as const).map((id) => ({
    id,
    trigger: `.rail-right [data-rail="${id}"]`,
    shown: `#dock-panel-${id}:not([hidden]) > *`
  }))
];

/**
 * Every panel of the sidebar and the dock shown once, untimed, ending on Pages and the dock's Site styles view: the editor
 * builds a panel the first time it shows (#1042), and these scenarios measure what panels that have been built do while
 * they are hidden. Insert asks for its components' thumbnails as it shows; they are left to finish first.
 */
async function showEveryPanel(ctx: ScenarioContext): Promise<void> {
  const { win } = ctx;
  if (!(await win.locator('#editor-dock').isVisible())) await win.locator('.rail-right [data-rail="inspect"]').click();
  for (const p of EVERY_PANEL) {
    // A rail button pressed again hides its view: one whose list the sidebar already shows is left as it is (a
    // workspace's button stays pressed with its list hidden).
    if ((await win.locator(p.trigger).getAttribute('aria-controls')) !== 'editor-sidebar') await win.locator(p.trigger).click();
    await win.locator(p.shown).first().waitFor({ state: 'visible', timeout: 15_000 });
  }
  await thumbsQuiet(ctx, 'every panel shown once');
}

export const panels: Scenario = {
  name: 'panels',
  after: 'open',
  description:
    'With every panel hidden but the dock’s Site styles view, click the home hero on the canvas; then, with the Inspector shown, change its Heading there.',
  async run(ctx) {
    const { win } = ctx;
    // Its own heading, never the one another scenario in the chain (edit) may have left.
    const heading = `Panels heading ${ctx.iteration}`;
    const before = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
    expect(before, 'no project is open');
    // Not timed: every panel shown once, so each is built; then every sidebar view hidden (the open one's rail button
    // pressed again), the dock open on Site styles.
    await showEveryPanel(ctx);
    const pressed = win.locator('.rail button[aria-pressed="true"]');
    if (await pressed.count()) await pressed.first().click();
    await win.locator('#editor-sidebar').waitFor({ state: 'hidden', timeout: 15_000 });
    if (!(await win.locator('#editor-dock').isVisible())) await win.locator('.rail-right [data-rail="inspect"]').click();
    await showDockView(win, 'styles');
    // Nothing of the hero selected (a scenario before this one may have left it so), so the click changes the selection.
    for (let i = 0; i < 4 && (await heroChip(win).count()); i++) await win.keyboard.press('Escape');
    expect(!(await heroChip(win).count()), `the ${HERO_NAME} is still selected, so the click would change nothing`);
    // Hidden, not gone: every panel's content is in the page, and stays the same elements through the scenario (each is
    // tagged here and looked for afterwards), so a panel shown again has what it had, not a new copy.
    const views = await tagPanels(win);
    expect(
      views.length === EVERY_PANEL.length && views.every(Boolean),
      `only ${views.filter(Boolean).length} of the sidebar's and dock's ${views.length} panels are in the page`
    );
    // Choosing the panels saves the workspace 300 ms later: that save lands before the click, not in it.
    await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
    await clickThenEdit(ctx, 'panels', before, heading);
    // After the window: the panels hidden through it are still there, and Layers, shown again, is up to date at once.
    const still = await panelsKept(win);
    expect(
      still.length === views.length && still.every(Boolean),
      `${still.filter((x) => !x).length} of the panels were replaced or left the page while hidden`
    );
    await win.getByRole('button', { name: 'Layers', exact: true }).first().click();
    await win.locator('#editor-sidebar').waitFor({ state: 'visible', timeout: 15_000 });
    const chosen = await win.locator('#editor-sidebar').getByRole('treeitem', { name: HERO_NAME, selected: true }).count();
    expect(chosen > 0, `Layers, shown again, does not have the ${HERO_NAME} selected`);
  },
  measure(trace) {
    return measureClickThenEdit(trace, 'panels').m;
  }
};

// ---------------------------------------------------------------------------
// panelsInUse
// ---------------------------------------------------------------------------

/** The work over the whole site a panel does as it renders (src/renderer/src/lib/perf-panels.tsx), as `panelsInUse` names it. */
export const SITE_WORK = { seoOverviews: 'seo.overviews', seoRoutes: 'seo.routes', chatStarters: 'chat.starters' } as const;
/** The post `panelsInUse` writes and checks in the SEO view, made when the fixture has none. */
const IN_USE_POST = { collectionId: 'posts', entryId: 'en_inuse', title: 'Panels in use post' };
/** The post's address in the SEO view (seoSubjectKey). */
const seoKey = (p: { collectionId: string; entryId: string }) => `entry:${p.collectionId}:${p.entryId}`;
/** The writer's title field, and the SEO view's document for the post. */
const writerTitle = (win: Page) => win.locator('.post-writer .post-title-input');
const seoDoc = (win: Page, key: string) => win.locator(`.seo-view [data-seo-doc="${key}"]`);
type Tagged = { __perfKept?: boolean };

export const panelsInUse: Scenario = {
  name: 'panelsInUse',
  after: 'open',
  description:
    'As panels, with each panel holding work: a post open in the writer, that post chosen in the SEO view, and an AI provider connected (the scripted model) with starters offered, every one of them hidden.',
  async run(ctx) {
    const { win } = ctx;
    const heading = `Panels in use heading ${ctx.iteration}`;
    const server = await new MockOpenAIServer().start();
    try {
      // Not timed: the scripted model connected (no live provider; nothing is sent to it), and the reload that takes it.
      await win.evaluate(
        (url) =>
          (globalThis as unknown as EditorPage).builder.app.setSettings({
            ai: {
              provider: 'local',
              models: { local: 'test-model' },
              local: { baseURL: url, allowRemote: false, toolMode: 'native', contextWindow: 131_072 }
            }
          } as never),
        server.baseURL
      );
      await win.reload();
      await win.locator('.editor').waitFor({ timeout: 60_000 });
      await preview(win).locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 60_000 });
      // Every panel shown once, so each is built (the reload built only the ones it shows).
      await showEveryPanel(ctx);
      // A post to write: the fixture's first, or one made for it when the fixture has none.
      let snap = await snapshotOf(win);
      expect(snap, 'no project is open');
      const posts = Object.hasOwn(snap.state.collections, IN_USE_POST.collectionId)
        ? Object.keys(snap.state.collections[IN_USE_POST.collectionId].entries).sort()
        : [];
      if (!posts.length) {
        const made = await win.evaluate(
          (p) =>
            (globalThis as unknown as EditorPage).builder.project.apply(
              {
                operations: [
                  ...(p.collection ? [] : [{ type: 'collection.create', collectionId: p.collectionId }]),
                  {
                    type: 'entry.create',
                    collectionId: p.collectionId,
                    entryId: p.entryId,
                    title: p.title,
                    publishedAt: '2024-01-02',
                    draft: false,
                    excerpt: 'A post for the benchmark.',
                    body: ['A post for the benchmark.']
                  }
                ] as never
              },
              { label: 'Benchmark post' }
            ),
          { ...IN_USE_POST, collection: Object.hasOwn(snap.state.collections, IN_USE_POST.collectionId) }
        );
        expect((made as { ok?: boolean }).ok !== false, `the benchmark's post could not be made: ${JSON.stringify(made).slice(0, 300)}`);
        snap = await snapshotOf(win);
      }
      const post = { collectionId: IN_USE_POST.collectionId, entryId: posts[0] ?? IN_USE_POST.entryId };
      const postTitle = snap?.state.collections[post.collectionId]?.entries[post.entryId]?.title;
      expect(postTitle, `the project has no post ${post.entryId} to write`);
      // The AI column, in Edit mode, offering its starters: what a connected provider works out from the project.
      await showAi(win);
      await composer(win).waitFor({ timeout: 15_000 });
      const asking = win.getByRole('button', { name: /^What your next message does: Ask/ });
      if (await asking.count()) {
        await asking.first().click();
        await win.getByRole('menuitemradio', { name: /^Edit/ }).click();
      }
      await win.locator('#editor-ai .suggestion').first().waitFor({ timeout: 15_000 });
      // The post open in the writer, from the Posts panel.
      await win.locator('.rail [data-rail="posts"]').click();
      // The list draws only the rows near its view (#4302): scrolled down until the post's row is drawn, as by hand.
      await win
        .locator(POSTS_BODY)
        .first()
        .evaluate(async (el, id) => {
          const body = el as unknown as {
            scrollTop: number;
            scrollHeight: number;
            clientHeight: number;
            querySelector(s: string): unknown;
          };
          for (let y = 0; y <= body.scrollHeight && !body.querySelector(`[data-entry="${id}"]`); y += Math.max(1, body.clientHeight / 2)) {
            body.scrollTop = y;
            await new Promise((r) => setTimeout(r, 50));
          }
        }, post.entryId);
      await win.locator(`.entry-list [data-entry="${post.entryId}"] .entry-list-title`).click();
      await win.locator('.post-writer-holder').waitFor({ state: 'visible', timeout: 15_000 });
      await writerTitle(win).waitFor({ timeout: 15_000 });
      expect((await writerTitle(win).inputValue()) === postTitle, `the writer does not hold the post “${postTitle}”`);
      // The same post chosen in the SEO view.
      const key = seoKey(post);
      await win.locator('.rail [data-rail="seo"]').click();
      await win.locator('.seo-view-holder').waitFor({ state: 'visible', timeout: 15_000 });
      // Its list draws only the rows near its view too (#4304).
      await win.locator('#editor-sidebar .seo-panel .panel-body').evaluate(async (el, key) => {
        const body = el as unknown as {
          scrollTop: number;
          scrollHeight: number;
          clientHeight: number;
          querySelector(s: string): unknown;
        };
        for (let y = 0; y <= body.scrollHeight && !body.querySelector(`[data-seo="${key}"]`); y += Math.max(1, body.clientHeight / 2)) {
          body.scrollTop = y;
          await new Promise((r) => setTimeout(r, 50));
        }
      }, key);
      await win.locator(`#editor-sidebar .seo-panel [data-seo="${key}"]`).click();
      await seoDoc(win, key).waitFor({ timeout: 15_000 });
      // Every sidebar view hidden (the SEO view's rail button pressed again), so the writer and the SEO view are both
      // put away holding the post, and the dock open on Site styles, so the AI panel is hidden too.
      await win.locator('.rail [data-rail="seo"]').click();
      await win.locator('#editor-sidebar').waitFor({ state: 'hidden', timeout: 15_000 });
      await win.locator('.seo-view-holder').waitFor({ state: 'hidden', timeout: 15_000 });
      await win.locator('.post-writer-holder').waitFor({ state: 'hidden', timeout: 15_000 });
      await showDockView(win, 'styles');
      expect(await seoDoc(win, key).count(), 'the SEO view, put away, no longer holds the post');
      expect(await writerTitle(win).count(), 'the writer, put away, no longer holds the post');
      for (let i = 0; i < 4 && (await heroChip(win).count()); i++) await win.keyboard.press('Escape');
      expect(!(await heroChip(win).count()), `the ${HERO_NAME} is still selected, so the click would change nothing`);
      const before = await snapshotOf(win);
      expect(before, 'no project is open');
      // Hidden, not gone: the panels, the writer's title and the SEO view's document stay the same elements throughout.
      const views = await tagPanels(win);
      expect(
        views.length === EVERY_PANEL.length && views.every(Boolean),
        `only ${views.filter(Boolean).length} of the sidebar's and dock's ${views.length} panels are in the page`
      );
      await writerTitle(win).evaluate((el) => void ((el as unknown as Tagged).__perfKept = true));
      await seoDoc(win, key).evaluate((el) => void ((el as unknown as Tagged).__perfKept = true));
      await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
      await clickThenEdit(ctx, 'panelsInUse', before, heading);
      // After the windows: everything hidden through them is still there.
      const still = await panelsKept(win);
      expect(
        still.length === views.length && still.every(Boolean),
        `${still.filter((x) => !x).length} of the panels were replaced or left the page while hidden`
      );
      expect(
        await writerTitle(win).evaluate((el) => (el as unknown as Tagged).__perfKept === true),
        'the writer was replaced while hidden'
      );
      expect(
        await seoDoc(win, key).evaluate((el) => (el as unknown as Tagged).__perfKept === true),
        'the SEO view’s document was replaced while hidden'
      );
      // The AI panel, shown again, offers starters for the hero the click selected while it was hidden, at once.
      await showAi(win);
      const starters = await win.locator('#editor-ai .suggestion').allTextContents();
      expect(
        starters.some((t) => t.toLowerCase().includes(HERO_NAME.toLowerCase())),
        `the AI panel, shown again, offers ${starters.length ? starters.map((t) => `“${t.trim()}”`).join(', ') : 'no starters'}, none about the ${HERO_NAME} selected`
      );
      // The post renamed while the writer and the SEO view are hidden: each, shown again, has the new title at once.
      const renamed = `${postTitle} (renamed ${ctx.iteration})`;
      const r = await win.evaluate(
        (a) =>
          (globalThis as unknown as EditorPage).builder.project.apply(
            { operations: [{ type: 'entry.update', collectionId: a.collectionId, entryId: a.entryId, title: a.title }] as never },
            { label: 'Benchmark rename' }
          ),
        { ...post, title: renamed }
      );
      expect((r as { ok?: boolean }).ok !== false, `the post could not be renamed: ${JSON.stringify(r).slice(0, 300)}`);
      await ctx.waitTrace((t) => !!t.first('renderer.commit', atRevision(before.revision + 2)), 30_000);
      await win.locator('.rail [data-rail="seo"]').click();
      await win.locator('.seo-view-holder').waitFor({ state: 'visible', timeout: 15_000 });
      const seoTitle = (await win.locator('.seo-view .seo-bar .seo-title').first().textContent())?.trim();
      expect(
        seoTitle === renamed,
        `the SEO view, shown again, names ${seoTitle ? `“${seoTitle}”` : 'nothing'}, not the renamed post “${renamed}”`
      );
      await win.locator('.rail [data-rail="posts"]').click();
      await win.locator('.post-writer-holder').waitFor({ state: 'visible', timeout: 15_000 });
      const written = await writerTitle(win).inputValue();
      expect(written === renamed, `the writer, shown again, holds “${written}”, not the renamed post “${renamed}”`);
    } finally {
      await server.stop();
    }
  },
  measure(trace) {
    const { m, windows } = measureClickThenEdit(trace, 'panelsInUse');
    // The work over the whole site done in each window: every panel that did it is hidden there but the one shown.
    for (const [phase, [from, to]] of Object.entries(windows)) {
      if (!from || !to) continue;
      for (const [metric, name] of Object.entries(SITE_WORK)) {
        if (from.c?.[name] === undefined) m.need(`panelsInUse.${phase}.${metric} (the editor did not count ${name})`, undefined);
        else m.count(`panelsInUse.${phase}.${metric}`, counter(to, name) - counter(from, name));
      }
    }
    return m;
  }
};

// ---------------------------------------------------------------------------
// firstShow
// ---------------------------------------------------------------------------

/** The sidebar's view shown now. */
const SHOWN_VIEW = '#editor-sidebar .side-panel-view:not([hidden])';
/**
 * The panels `firstShow` shows for the first time, in this order, after the project opens on its default panels
 * (Pages in the sidebar, the right side closed): the rail button or dock tab a person clicks (`trigger`), and what shows
 * the panel usable (`ready`: content of that panel's own, in the view now shown, laid out: its rows or tiles, or the
 * empty state a fixture without them shows). The SEO view comes last: while it is in front the Inspector shows its
 * guidance rather than the page, and leaving it is work of its own.
 */
export const FIRST_SHOW = [
  {
    id: 'posts',
    trigger: '.rail [data-rail="posts"]',
    ready: '.post-writer-holder:not([hidden]) .entry-list [data-entry], .post-writer-holder:not([hidden]) .content-start'
  },
  { id: 'layers', trigger: '.rail [data-rail="layers"]', ready: `${SHOWN_VIEW} .layers-tree [role="treeitem"]` },
  { id: 'insert', trigger: '.rail [data-rail="insert"]', ready: `${SHOWN_VIEW} .insert-body .insert-tile` },
  { id: 'components', trigger: '.rail [data-rail="components"]', ready: `${SHOWN_VIEW} .components-panel .cmp-body` },
  {
    id: 'assets',
    trigger: '.rail [data-rail="assets"]',
    ready: `${SHOWN_VIEW} .asset-host .asset-grid [data-asset], ${SHOWN_VIEW} .asset-host .asset-body-empty`
  },
  { id: 'site', trigger: '.rail [data-rail="site"]', ready: '.site-settings-holder:not([hidden]) .site-settings-view' },
  { id: 'chat', trigger: '.rail-right [data-rail="ai"]', ready: '#editor-ai .ai-column-body .chat-connect-start button' },
  { id: 'inspect', trigger: '.rail-right [data-rail="inspect"]', ready: '#dock-panel-inspect:not([hidden]) .panel-body.insp' },
  { id: 'styles', trigger: '.rail-right [data-rail="styles"]', ready: '#dock-panel-styles:not([hidden]) .panel-body.ss' },
  { id: 'seo', trigger: '.rail [data-rail="seo"]', ready: '.seo-view-holder:not([hidden]) .seo-view [data-seo-row]' }
] as const;
/** How long a shown panel is left before its window ends, so the work its showing set off (focus, effects) is counted. */
const FIRST_SHOW_SETTLE_MS = 300;
/** What `firstShow` types into Insert's search, and how far it scrolls the Posts list, to see both kept. */
const FIRST_SHOW_SEARCH = 'hero';
const FIRST_SHOW_SCROLL = 600;
const FIRST_SHOW_SEARCH_FIELD = `${SHOWN_VIEW} .insert-search input`;
/** The Posts list's scrolling body. */
const POSTS_BODY = '.post-writer-holder:not([hidden]) .entry-list-scroll';

/**
 * The first-show watch, run in the editor's page: the time of the click on `trigger` (the event's), and the time it
 * first saw `ready` in the page and laid out (a box of some size), checked at every animation frame after the click and
 * read from the clock as it is seen, so the layout the check itself forces is in it. Both on the page's clock. Source
 * text, as the frame watch is.
 */
const watchFirstShow = (trigger: string, ready: string) => `(() => {
  const w = { clickAt: null, readyAt: null, on: true };
  const onClick = (e) => { if (w.clickAt === null && e.target && e.target.closest && e.target.closest(${JSON.stringify(trigger)})) w.clickAt = e.timeStamp; };
  document.addEventListener('click', onClick, true);
  const tick = () => {
    if (!w.on) return;
    if (w.clickAt !== null) {
      const el = document.querySelector(${JSON.stringify(ready)});
      const r = el ? el.getBoundingClientRect() : null;
      if (r && r.width > 0 && r.height > 0) w.readyAt = performance.now();
    }
    if (w.readyAt === null) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  w.stop = () => { w.on = false; document.removeEventListener('click', onClick, true); return { clickAt: w.clickAt, readyAt: w.readyAt }; };
  globalThis.__perfFirstShow = w;
})()`;

/**
 * The element each `firstShow` panel's content is held in once shown: tagged after its first show, looked for after.
 * The Inspector's is its status line, which it renders whatever it shows: its body is drawn anew by design when what it
 * shows changes (the SEO view's guidance while that is in front), but a new status line is a new Inspector.
 */
const firstShowHolder = (id: (typeof FIRST_SHOW)[number]['id']) =>
  id === 'chat'
    ? '#editor-ai .ai-column-body .chat'
    : id === 'seo'
      ? '.seo-view-holder .seo-view'
      : id === 'site'
        ? '.site-settings-holder .site-settings-view'
        : id === 'inspect'
          ? '#dock-panel-inspect #insp-announce'
          : id === 'styles'
            ? `#dock-panel-${id} > *`
            : `${SHOWN_VIEW} > *`;

export const firstShow: Scenario = {
  name: 'firstShow',
  after: 'open',
  description:
    'With the project just opened on its default panels (Pages, with the right side closed), show each other panel of the sidebar and the dock for the first time, from the click to its content laid out; then each again, kept as it was.',
  async run(ctx) {
    const { win, fixture } = ctx;
    const snap = await snapshotOf(win);
    expect(snap, 'no project is open');
    // The opening's own panels, as a project opens on them by default: every other one is shown here for the first time.
    expect(
      (await win.locator('.rail [data-rail="pages"]').getAttribute('aria-pressed')) === 'true',
      'the project did not open on Pages in the sidebar'
    );
    expect(
      !(await win.locator('#editor-dock').isVisible()) &&
        !(await win.locator('#editor-ai').isVisible()) &&
        !(await win.locator('.rail-right [data-rail][aria-pressed="true"]').count()),
      'the project did not open with all the right rail views closed'
    );
    await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
    await ctx.mark('scenario.start', { scenario: 'firstShow' });
    let postsScroll = 0;
    for (const p of FIRST_SHOW) {
      // A right rail button whose view already shows would hide it (#2965): the view is put away first, untimed.
      if (p.trigger.startsWith('.rail-right') && (await win.locator(p.trigger).first().getAttribute('aria-pressed')) === 'true') {
        await win.locator(p.trigger).first().click();
        await win.locator(`${p.trigger}[aria-pressed="false"]`).first().waitFor({ timeout: 15_000 });
      }
      await win.evaluate(watchFirstShow(p.trigger, p.ready));
      await ctx.mark('firstShow.panel', { scenario: 'firstShow', panel: p.id, edge: 'start' });
      await win.locator(p.trigger).first().click();
      await win.waitForFunction(
        () => (globalThis as unknown as { __perfFirstShow: { readyAt: number | null } }).__perfFirstShow.readyAt !== null,
        undefined,
        { timeout: 30_000, polling: 50 }
      );
      const seen = (await win.evaluate('globalThis.__perfFirstShow.stop()')) as { clickAt: number | null; readyAt: number | null };
      await sleep(FIRST_SHOW_SETTLE_MS);
      await ctx.mark('firstShow.panel', {
        scenario: 'firstShow',
        panel: p.id,
        edge: 'end',
        ms: seen.clickAt !== null && seen.readyAt !== null ? seen.readyAt - seen.clickAt : -1
      });
      // Shown with what it is for: the project's posts, the home page's layers, the catalogue, the library, the site's
      // pages in the SEO overview, the page in the Inspector, the AI column, Site styles and Site settings.
      const view = win.locator(p.ready).first();
      if (p.id === 'posts' && fixture.entries)
        expect(await win.locator(`${POSTS_BODY} [data-entry]`).count(), 'Posts, shown, lists none of the project’s posts');
      if (p.id === 'layers')
        expect(
          await win.locator('#editor-sidebar').getByRole('treeitem', { name: HERO_NAME }).count(),
          `Layers, shown, does not list the home page’s ${HERO_NAME}`
        );
      if (p.id === 'assets' && fixture.assets)
        expect(await win.locator(ASSET_TILES).count(), 'Assets, shown, shows none of the library’s images');
      if (p.id === 'seo') {
        // The table and the sidebar draw only the rows near their views (#4304): the table says how many it holds.
        const total = Number(await win.locator('.seo-view .seo-ov-table').getAttribute('aria-rowcount')) - 1;
        expect(total >= fixture.pages, `the SEO view, shown, lists ${total} documents, fewer than the project’s ${fixture.pages} pages`);
        expect(
          await win.locator(`#editor-sidebar .seo-panel [data-seo="page:${fixture.homePageId}"]`).count(),
          'the SEO view, shown, does not list the home page'
        );
      }
      expect(await view.isVisible(), `the ${p.id} panel, shown, is not on screen`);
      // Tagged, so the same content is looked for when it is shown again.
      await win
        .locator(firstShowHolder(p.id))
        .first()
        .evaluate((el, id) => void ((el as unknown as { __perfKept?: string }).__perfKept = id), p.id);
      if (p.id === 'insert') await win.locator(FIRST_SHOW_SEARCH_FIELD).first().fill(FIRST_SHOW_SEARCH);
      if (p.id === 'posts' && fixture.entries) {
        postsScroll = await win
          .locator(POSTS_BODY)
          .first()
          .evaluate((el, y) => {
            const e = el as unknown as { scrollTop: number };
            e.scrollTop = y;
            return e.scrollTop;
          }, FIRST_SHOW_SCROLL);
        // A list long enough to scroll (every fixture with posts) is left part of the way down.
        if (fixture.entries >= 50) expect(postsScroll > 0, 'the Posts list did not scroll');
      }
      // The workspace save the choice set off (300 ms later) lands before the next panel's window, and so does the
      // drawing of the components' thumbnails Insert asked for.
      if (p.id === 'insert') await thumbsQuiet(ctx, 'Insert shown');
      await sleep(WORKSPACE_SAVE_WAIT_MS);
    }
    await ctx.mark('scenario.end', { scenario: 'firstShow' });
    await ctx.waitTrace(
      (t) => !!t.first('scenario.end', forScenario('firstShow', 'renderer')) && !!t.first('scenario.end', forScenario('firstShow', 'main'))
    );
    // Untimed: each panel shown again is the content it had, with Insert's search and the Posts list's scroll kept.
    for (const p of FIRST_SHOW) {
      // A right rail button whose view already shows is left alone: pressing it would hide the view (#2965).
      if (!(p.trigger.startsWith('.rail-right') && (await win.locator(p.trigger).first().getAttribute('aria-pressed')) === 'true'))
        await win.locator(p.trigger).first().click();
      // Chosen (its rail button pressed), and its content in the page.
      await win.locator(`${p.trigger}[aria-pressed="true"]`).first().waitFor({ timeout: 15_000 });
      await win.locator(firstShowHolder(p.id)).first().waitFor({ state: 'attached', timeout: 15_000 });
      const kept = await win
        .locator(firstShowHolder(p.id))
        .first()
        .evaluate((el) => (el as unknown as { __perfKept?: string }).__perfKept ?? null);
      expect(
        kept === p.id,
        `the ${p.id} panel, shown again, is ${kept ? `the ${kept} panel’s content` : 'new content'}, not what it showed before`
      );
      if (p.id === 'insert') {
        const q = await win.locator(FIRST_SHOW_SEARCH_FIELD).first().inputValue();
        expect(q === FIRST_SHOW_SEARCH, `Insert, shown again, searches for “${q}”, not “${FIRST_SHOW_SEARCH}”`);
      }
      if (p.id === 'posts' && fixture.entries) {
        const top = await win
          .locator(POSTS_BODY)
          .first()
          .evaluate((el) => (el as unknown as { scrollTop: number }).scrollTop);
        expect(
          Math.abs(top - postsScroll) <= 1,
          `the Posts list, shown again, is scrolled to ${top} px, not the ${postsScroll} px it was left at`
        );
      }
    }
  },
  measure(trace) {
    const m = new Collector();
    const at = (id: string, edge: 'start' | 'end') =>
      m.need(
        `firstShow.panel ${id} ${edge}`,
        trace.first(
          'firstShow.panel',
          (r) => r.proc === 'renderer' && r.attrs?.scenario === 'firstShow' && r.attrs?.panel === id && r.attrs?.edge === edge
        )
      );
    let total = 0;
    for (const p of FIRST_SHOW) {
      const start = at(p.id, 'start');
      const end = at(p.id, 'end');
      if (!start || !end) continue;
      const ms = end.attrs?.ms;
      if (typeof ms === 'number' && ms >= 0) {
        m.ms(`firstShow.${p.id}.ms`, ms);
        total += ms;
      } else m.need(`firstShow.${p.id}.ms (the first-show watch)`, undefined);
      if (trackless(start) || trackless(end)) m.need(`firstShow.${p.id}.renders (the editor did not count component renders)`, undefined);
      else m.count(`firstShow.${p.id}.renders`, counter(end, 'react.renders') - counter(start, 'react.renders'));
      commits(m, trace, `firstShow.${p.id}.rendererCommits`, start, end);
    }
    m.ms('firstShow.totalMs', total);
    return m;
  }
};

// ---------------------------------------------------------------------------
// layers
// ---------------------------------------------------------------------------

/** The pages `layers` makes and works in, by how many nodes each holds. */
export const LAYERS_SIZES = [300, 1000] as const;
/** What a layers page is measured by: clicks on rows, steps of the arrow keys, and edits from a row's eye, each a sample. */
export const LAYERS_KINDS = ['click', 'key', 'edit'] as const;
export type LayersKind = (typeof LAYERS_KINDS)[number];
export const LAYERS_SAMPLES: Record<LayersKind, number> = { click: 7, key: 7, edit: 2 };
/** How long a sample goes on once its change is shown, so the work it set off afterwards (focus, scrolling, effects) is counted. */
const LAYERS_SETTLE_MS = 300;
/** A sample the project's being read again from disk lands in is done again, up to this many times. */
const LAYERS_TRIES = 5;

export { layersPage, type LayersPage };

/** A node's containers on its page, nearest first. */
export function layersAncestors(page: LayersPage, nodeId: string): string[] {
  const out: string[] = [];
  for (let p = page.parents.get(nodeId) ?? null; p; p = page.parents.get(p) ?? null) out.push(p);
  return out;
}

/** A node and everything inside it, in outline order. */
function layersSubtree(page: LayersPage, nodeId: string): string[] {
  return page.order.filter((n) => n === nodeId || layersAncestors(page, n).includes(nodeId));
}

/** What Layers shows of a page's rows: their order, and which are selected, hold the selection, or are hidden. */
interface LayersRows {
  /** Every row of the tree, the shared header's and footer's too. */
  all: number;
  closed: number;
  rows: string[];
  selected: string[];
  within: string[];
  hidden: string[];
  hiddenBy: string[];
  focused: string | null;
}

/**
 * Every row of Layers in order, read by scrolling through the tree: only the rows near its view are drawn (#3889). Each
 * is placed by where it sits in the tree's content, which the rows not drawn hold too; the view is put back after.
 * Source text: run in the page, it gives the rows' elements in order, with whatever was drawn last.
 */
const LAYERS_EVERY_ROW = `
  const box = document.querySelector('.layers-tree');
  const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const seen = new Map();
  const was = box.scrollTop;
  for (let top = 0; ; top += Math.max(40, box.clientHeight / 2)) {
    box.scrollTop = top;
    await frame();
    const at = box.getBoundingClientRect().top - box.scrollTop;
    for (const r of box.querySelectorAll('[role="treeitem"]')) seen.set(r.dataset.row, { r, y: r.getBoundingClientRect().top - at });
    if (top >= box.scrollHeight - box.clientHeight) break;
  }
  box.scrollTop = was;
  await frame();
  const tree = [...seen.values()].sort((a, b) => a.y - b.y).map((x) => x.r);
`;

/** Read in the editor's page. Source text, not a function: the scripts' compiler wraps a named function in a helper the
 *  page does not have (see WATCH_FRAMES). */
const LAYERS_ROWS = (owner: string) => `(async () => {
  const owner = ${JSON.stringify(owner)};
  const focused = document.activeElement?.closest('.layers-tree [role="treeitem"]')?.dataset.node ?? null;
  ${LAYERS_EVERY_ROW}
  const out = { all: tree.length, closed: 0, rows: [], selected: [], within: [], hidden: [], hiddenBy: [], focused };
  for (const r of tree) {
    if (r.getAttribute('aria-expanded') === 'false') out.closed++;
    if (r.getAttribute('data-owner') !== owner) continue;
    const id = r.dataset.node ?? '';
    out.rows.push(id);
    if (r.getAttribute('aria-selected') === 'true') out.selected.push(id);
    if (r.classList.contains('contains-sel')) out.within.push(id);
    if (r.classList.contains('is-hidden')) out.hidden.push(id);
    if (r.querySelector('.layer-hider')) out.hiddenBy.push(id);
  }
  return out;
})()`;

/** Scroll Layers until a layer's row is drawn, and leave it in the middle of the view. Source text, as LAYERS_ROWS. */
const LAYERS_SHOW_ROW = (nodeId: string) => `(async () => {
  const box = document.querySelector('.layers-tree');
  const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const find = () => box.querySelector('[role="treeitem"][data-node=' + ${JSON.stringify(JSON.stringify(nodeId))} + ']');
  for (let top = 0; !find() && top <= box.scrollHeight; top += Math.max(40, box.clientHeight / 2)) {
    box.scrollTop = top;
    await frame();
  }
  find()?.scrollIntoView({ block: 'center' });
  await frame();
  return !!find();
})()`;

async function layersRows(win: Page, pageId: string): Promise<LayersRows> {
  return (await win.evaluate(LAYERS_ROWS(`page:${pageId}`))) as LayersRows;
}

const sameIds = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
const listed = (ids: string[]) => (ids.length > 4 ? `${ids.slice(0, 4).join(', ')} and ${ids.length - 4} more` : ids.join(', ') || 'none');

/**
 * Layers shows every layer of the page, in order, with `selected` the one selection, exactly its containers marked as
 * holding it, and exactly `hidden` dimmed as hidden in this preview, the ones a layer above hides saying so.
 */
function checkLayersRows(page: LayersPage, got: LayersRows, selected: string, hidden: string[], what: string) {
  expect(
    got.rows.length === page.size && got.rows.every((n, i) => n === page.order[i]),
    `${what}: Layers lists ${got.rows.length} rows of the ${page.title} page, not its ${page.size} layers in order`
  );
  expect(got.closed === 0, `${what}: ${got.closed} branches of Layers are closed`);
  expect(
    got.selected.length === 1 && got.selected[0] === selected,
    `${what}: Layers shows ${listed(got.selected)} selected, not ${selected}`
  );
  const up = layersAncestors(page, selected);
  expect(sameIds(got.within, up), `${what}: Layers marks ${listed(got.within)} as holding the selection, not its containers ${listed(up)}`);
  expect(
    sameIds(got.hidden, hidden),
    `${what}: Layers shows ${got.hidden.length} rows hidden in this preview (${listed(got.hidden)}), not ${hidden.length}`
  );
  const below = hidden.filter((n) => layersAncestors(page, n).some((a) => hidden.includes(a)));
  expect(sameIds(got.hiddenBy, below), `${what}: ${got.hiddenBy.length} rows say a layer above hides them, not ${below.length}`);
}

/** The editor's marks for one edge of one of `layers`' samples, in one attempt (any attempt without one). */
const atLayersSample =
  (size: number, kind: LayersKind, i: number, edge: 'start' | 'end', attempt?: number) =>
  (r: PerfRecord): boolean =>
    r.proc === 'renderer' &&
    r.attrs?.scenario === 'layers' &&
    r.attrs?.size === size &&
    r.attrs?.kind === kind &&
    r.attrs?.i === i &&
    r.attrs?.edge === edge &&
    (attempt === undefined || r.attrs?.attempt === attempt);

/**
 * A Layers eye click sends one document patch. Updates to the status of that same revision (for example the
 * preview catching up) arrive on the same channel. Count their work in the sample. Any further document change,
 * replacement of the project, reload or different revision contaminates it. A selection sends nothing at all.
 */
export function layersSampleClean(trace: Trace, kind: LayersKind, start: number, end: number): boolean {
  if (trace.first('session.reloadFromDisk', inProc('main'), start, end)) return false;
  const received = trace.all('renderer.snapshotReceived', inProc('renderer'), start, end);
  const edits = trace.all('edit.requested', inProc('renderer'), start, end);
  if (kind !== 'edit') return !received.length && !edits.length;
  const revision = edits[0]?.attrs?.revision;
  return (
    edits.length === 1 &&
    typeof revision === 'number' &&
    received.length > 0 &&
    received[0].t >= edits[0].t &&
    received.every((r, i) => r.attrs?.revision === revision + 1 && r.attrs.content === (i === 0 ? 'documents' : 'metadata'))
  );
}

/** A sample's window in its last attempt, the one measured. */
export function layersWindow(t: Trace, size: number, kind: LayersKind, i: number): { start?: PerfRecord; end?: PerfRecord } {
  const starts = t.all('layers.sample', atLayersSample(size, kind, i, 'start'));
  if (!starts.length) return {};
  const attempt = Math.max(...starts.map((r) => (typeof r.attrs?.attempt === 'number' ? r.attrs.attempt : 0)));
  return {
    start: starts.find((r) => r.attrs?.attempt === attempt),
    end: t.first('layers.sample', atLayersSample(size, kind, i, 'end', attempt))
  };
}

/**
 * A listener in the editor's page, ahead of the editor's own, that marks each click and arrow key a person makes in
 * Layers at the moment the event happened (`layers.input`), and the end of the first frame painted after it
 * (`layers.painted`: a message posted from the frame's animation callback runs once the frame is drawn). The click
 * that the arrow keys make on the row they reach is the key's, not another input.
 */
const WATCH_LAYERS_INPUT = `(() => {
  if (globalThis.__layersInputWatched) return;
  globalThis.__layersInputWatched = true;
  for (const [type, kind] of [['click', 'click'], ['keydown', 'key']]) {
    document.addEventListener(type, (e) => {
      if (!e.isTrusted || !e.target?.closest?.('.layers-tree')) return;
      if (type === 'keydown' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      globalThis.__siteoriginPerf?.mark('layers.input', { kind }, performance.timeOrigin + e.timeStamp);
      requestAnimationFrame(() => {
        const ch = new MessageChannel();
        ch.port1.onmessage = () => globalThis.__siteoriginPerf?.mark('layers.painted', { kind });
        ch.port2.postMessage(0);
      });
    }, true);
  }
})()`;
async function watchLayersInput(win: Page) {
  await win.evaluate(WATCH_LAYERS_INPUT);
}

/** Show a sidebar view (its rail button pressed), and wait for it. */
async function showSidebar(win: Page, label: string) {
  const button = win.locator(`.rail [aria-label="${label}"]`);
  if ((await button.getAttribute('aria-controls')) !== 'editor-sidebar') await button.click();
  await win.locator('#editor-sidebar').waitFor({ state: 'visible', timeout: 15_000 });
}

/** Every branch of Layers opened, as a person opens them one by one, and the rows they show drawn. Only the rows near
 *  the view are drawn (#3889): each round scrolls through the tree, opening the closed ones it passes. */
async function openEveryBranch(win: Page) {
  for (let round = 0; round < 20; round++) {
    const closed = (await win.evaluate(`(async () => {
      const box = document.querySelector('.layers-tree');
      const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      let opened = 0;
      for (let top = 0; ; top += Math.max(40, box.clientHeight / 2)) {
        box.scrollTop = top;
        await frame();
        for (const r of box.querySelectorAll('[role="treeitem"][aria-expanded="false"]')) {
          r.querySelector('.tree-toggle')?.click();
          opened++;
        }
        await frame();
        if (top >= box.scrollHeight - box.clientHeight) break;
      }
      box.scrollTop = 0;
      await frame();
      return opened;
    })()`)) as number;
    if (!closed) return;
    await sleep(300);
  }
  throw new PredicateError('Layers still has closed branches after opening every one 20 times');
}

export const layers: Scenario = {
  name: 'layers',
  after: 'open',
  description:
    'On pages of 300 and 1,000 layers with every branch open in Layers, click rows, step through them with the arrow keys, and hide a section from its row’s eye and show it again.',
  deadlineMs: 10 * 60_000,
  async run(ctx) {
    const { win } = ctx;
    const editor = () => win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
    expect(await editor(), 'no project is open');
    // Not timed: the pages, each made in one change, and the input watch.
    const pages = LAYERS_SIZES.map(layersPage);
    for (const page of pages) {
      const r = await win.evaluate(
        async (a) => (globalThis as unknown as EditorPage).builder.project.apply({ operations: a.operations as never, label: a.label }),
        { operations: page.operations, label: `Make ${page.title}` }
      );
      expect(r.ok, `making the ${page.title} page failed: ${r.error?.message ?? 'no reason given'}`);
      await ctx.waitTrace((t) => !!t.first('renderer.commit', atRevision(r.revision)), 30_000);
    }
    await watchLayersInput(win);
    await ctx.mark('scenario.start', { scenario: 'layers' });
    for (const page of pages) {
      const tree = win.locator('.layers-tree');
      const row = (nodeId: string) => tree.locator(`[role="treeitem"][data-node="${nodeId}"]`);
      // Not timed: the page opened from Pages, Layers shown with every branch open, the first section selected.
      await showSidebar(win, 'Pages');
      await win.locator(`.side-panel-view:not([hidden]) [data-page="${page.pageId}"]`).first().click();
      await showSidebar(win, 'Layers');
      // The tree may keep the last page's scroll offset, past this page's first rows (only the rows near the view are
      // drawn, #3889): back to its top until this page's rows are there.
      await win.waitForFunction(
        `(() => { const box = document.querySelector('.layers-tree'); if (!box) return false; box.scrollTop = 0; return !!box.querySelector('[role="treeitem"][data-owner=${JSON.stringify(`page:${page.pageId}`)}]'); })()`,
        undefined,
        { timeout: 30_000 }
      );
      await row(page.order[0]).waitFor({ timeout: 30_000 });
      await openEveryBranch(win);
      await row(page.order[0]).locator('.layer-name').click();
      await row(page.order[0]).and(win.locator('[aria-selected="true"]')).waitFor({ timeout: 15_000 });
      let selected = page.order[0];
      let hidden = page.hidden;
      const shown = await layersRows(win, page.pageId);
      checkLayersRows(page, shown, selected, hidden, `${page.title} opened`);
      await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));

      /**
       * One sample: `act` makes the change, which is done once `done` finds it in the trace; the window then stays open
       * LAYERS_SETTLE_MS more. A window with another change (see layersSampleClean) is done again from where
       * it started, `undo` putting that back first.
       */
      const sample = async (
        kind: LayersKind,
        i: number,
        act: () => Promise<void>,
        done: (t: Trace, from: number) => boolean,
        undo: () => Promise<void>
      ) => {
        for (let attempt = 1; ; attempt++) {
          const at = { scenario: 'layers', size: page.size, kind, i, attempt };
          await ctx.mark('layers.sample', { ...at, edge: 'start', rows: shown.all });
          await act();
          await ctx.waitTrace((t) => {
            const s = t.first('layers.sample', atLayersSample(page.size, kind, i, 'start', attempt));
            return !!s && done(t, s.t);
          }, 30_000);
          await sleep(LAYERS_SETTLE_MS);
          await ctx.mark('layers.sample', { ...at, edge: 'end' });
          const t = await ctx.waitTrace((x) => !!x.first('layers.sample', atLayersSample(page.size, kind, i, 'end', attempt)), 15_000);
          const s = t.first('layers.sample', atLayersSample(page.size, kind, i, 'start', attempt));
          const e = t.first('layers.sample', atLayersSample(page.size, kind, i, 'end', attempt));
          expect(s && e, `the ${page.title} ${kind} ${i + 1} window was never marked`);
          if (layersSampleClean(t, kind, s.t, e.t)) return;
          if (attempt >= LAYERS_TRIES)
            throw new Error(`unexpected project changes or reloads during ${page.title} ${kind} ${i + 1} in all ${LAYERS_TRIES} attempts`);
          await undo();
          await sleep(QUIET_MS);
        }
      };
      const selectionShown = (kind: LayersKind) => (t: Trace, from: number) => {
        const input = t.first('layers.input', (r) => r.proc === 'renderer' && r.attrs?.kind === kind, from);
        return (
          !!input &&
          !!t.first('renderer.selectionCommit', (r) => r.proc === 'renderer' && r.attrs?.selected === true, input.t) &&
          !!t.first('layers.painted', (r) => r.proc === 'renderer' && r.attrs?.kind === kind, input.t)
        );
      };
      /** Put a row in Layers' view: it may not be drawn (only the rows near the view are, #3889). */
      const showRow = async (nodeId: string) =>
        expect((await win.evaluate(LAYERS_SHOW_ROW(nodeId))) === true, `Layers has no row for ${nodeId}`);
      /** Select a row by a click, untimed, as the way back for a sample done again. */
      const clickRow = async (nodeId: string) => {
        await showRow(nodeId);
        await row(nodeId).locator('.layer-name').click();
        await row(nodeId).and(win.locator('[aria-selected="true"]')).waitFor({ timeout: 15_000 });
        await sleep(LAYERS_SETTLE_MS);
      };

      // Clicks: each row scrolled into view and pointed at first (untimed), then pressed where the pointer is.
      for (const [i, target] of page.clicks.entries()) {
        const from = selected;
        const name = row(target).locator('.layer-name');
        const ready = async () => {
          await showRow(target);
          await name.scrollIntoViewIfNeeded();
          await name.hover();
          await sleep(150);
        };
        await ready();
        await sample(
          'click',
          i,
          async () => {
            await win.mouse.down();
            await win.mouse.up();
          },
          selectionShown('click'),
          async () => {
            await clickRow(from);
            await ready();
          }
        );
        selected = target;
        checkLayersRows(page, await layersRows(win, page.pageId), selected, hidden, `${page.title} click ${i + 1}`);
      }
      // Arrow keys: each step selects the row below the selected one, which keyboard focus follows.
      for (let i = 0; i < LAYERS_SAMPLES.key; i++) {
        const from = selected;
        const next = page.order[page.order.indexOf(from) + 1];
        const focus = (await layersRows(win, page.pageId)).focused;
        expect(focus === from, `keyboard focus is on ${focus ?? 'no row'} of Layers, not the selected ${from}`);
        await sample(
          'key',
          i,
          () => win.keyboard.press('ArrowDown'),
          selectionShown('key'),
          async () => {
            await win.keyboard.press('ArrowUp');
            await row(from).and(win.locator('[aria-selected="true"]')).waitFor({ timeout: 15_000 });
            await sleep(LAYERS_SETTLE_MS);
          }
        );
        selected = next;
        checkLayersRows(page, await layersRows(win, page.pageId), selected, hidden, `${page.title} key ${i + 1}`);
      }
      // Edits: a section hidden at every size from its row's eye, then shown again from the same eye.
      const eye = row(page.hides).locator('.layer-eye');
      const section = layersSubtree(page, page.hides);
      for (let i = 0; i < LAYERS_SAMPLES.edit; i++) {
        const hiding = i % 2 === 0;
        // The row pointed at first (untimed), which shows its eye.
        const ready = async () => {
          await showRow(page.hides);
          await row(page.hides).locator('.layer-name').scrollIntoViewIfNeeded();
          await row(page.hides).locator('.layer-name').hover();
          await sleep(150);
        };
        const revision = (await editor())?.revision ?? NaN;
        await ready();
        await sample(
          'edit',
          i,
          () => eye.click(),
          (t, from) => {
            const req = t.first('edit.requested', inProc('renderer'), from);
            const target = typeof req?.attrs?.revision === 'number' ? req.attrs.revision + 1 : NaN;
            return !!t.first('renderer.commit', (r) => r.proc === 'renderer' && r.attrs?.revision === target, req?.t ?? Infinity);
          },
          async () => {
            // The eye pressed again takes the edit back.
            await eye.click();
            await sleep(1000);
            await ready();
          }
        );
        const after = await editor();
        expect(
          after && after.revision > revision,
          `the ${page.title} eye left the project at revision ${after?.revision}, not past ${revision}`
        );
        const styles = (after.state.pages[page.pageId]?.nodes[page.hides] as { styles?: { base?: { hidden?: unknown } } } | undefined)
          ?.styles;
        expect(
          (styles?.base?.hidden === true) === hiding,
          `the project ${hiding ? 'does not hide' : 'still hides'} the ${page.title} section the eye ${hiding ? 'hid' : 'showed'}`
        );
        hidden = hiding ? [...page.hidden, ...section] : page.hidden;
        checkLayersRows(page, await layersRows(win, page.pageId), selected, hidden, `${page.title} ${hiding ? 'hide' : 'show'}`);
      }
    }
    await ctx.mark('scenario.end', { scenario: 'layers' });
    await ctx.waitTrace(
      (t) => !!t.first('scenario.end', forScenario('layers', 'renderer')) && !!t.first('scenario.end', forScenario('layers', 'main'))
    );
  },
  measure(trace) {
    const m = new Collector();
    const begin = m.need('scenario.start (renderer)', trace.first('scenario.start', forScenario('layers', 'renderer')));
    const end = m.need('scenario.end (renderer)', trace.first('scenario.end', forScenario('layers', 'renderer')));
    if (!begin || !end) return m;
    const byKind = (kind: string) => (r: PerfRecord) => r.proc === 'renderer' && r.attrs?.kind === kind;
    for (const size of LAYERS_SIZES) {
      const p = `layers.at${size}`;
      let rows: unknown;
      for (const kind of LAYERS_KINDS) {
        const got: Record<string, number[]> = {
          commitMs: [],
          paintMs: [],
          layersMs: [],
          rowRenders: [],
          renders: [],
          layersRenders: [],
          commits: [],
          findParent: [],
          subtreeIds: []
        };
        for (let i = 0; i < LAYERS_SAMPLES[kind]; i++) {
          const what = `${p} ${kind} ${i + 1}`;
          const w = layersWindow(trace, size, kind, i);
          const s = m.need(`layers.sample start (${what})`, w.start && w.start.t >= begin.t && w.start.t <= end.t ? w.start : undefined);
          const e = m.need(`layers.sample end (${what})`, w.end);
          if (!s || !e) continue;
          rows ??= s.attrs?.rows;
          if (kind === 'edit') {
            // From the editor receiving the edited project to the commit that shows it.
            const req = m.need(`edit.requested (${what})`, trace.first('edit.requested', inProc('renderer'), s.t, e.t));
            const target = typeof req?.attrs?.revision === 'number' ? req.attrs.revision + 1 : NaN;
            const received = m.need(
              `renderer.snapshotReceived (${what})`,
              trace.first(
                'renderer.snapshotReceived',
                (r) => r.proc === 'renderer' && r.attrs?.revision === target && r.attrs.content === 'documents',
                req?.t ?? Infinity,
                e.t
              )
            );
            const committed = m.need(
              `renderer.commit (${what})`,
              trace.first('renderer.commit', (r) => r.proc === 'renderer' && r.attrs?.revision === target, received?.t ?? Infinity, e.t)
            );
            if (received && committed) got.commitMs.push(committed.t - received.t);
          } else {
            // From the click or key, as the event happened, to the commit that shows the selection and the frame after it.
            const input = m.need(`layers.input (${what})`, trace.first('layers.input', byKind(kind), s.t, e.t));
            const shown = m.need(
              `renderer.selectionCommit (${what})`,
              trace.first('renderer.selectionCommit', (r) => r.proc === 'renderer' && r.attrs?.selected === true, input?.t ?? Infinity, e.t)
            );
            const painted = m.need(`layers.painted (${what})`, trace.first('layers.painted', byKind(kind), input?.t ?? Infinity, e.t));
            if (input && shown) got.commitMs.push(shown.t - input.t);
            if (input && painted) got.paintMs.push(painted.t - input.t);
          }
          // What the editor counted over the window: a counter it never had is missing, never a zero.
          const counted = (name: string, key: string) => {
            if (e.c?.[name] === undefined) return void m.need(`${name} (the editor never counted it)`, undefined);
            got[key].push(counter(e, name) - counter(s, name));
          };
          counted('layers.rows', 'rowRenders');
          counted('panel.layers.renders', 'layersRenders');
          counted('panel.layers.renderMs', 'layersMs');
          counted('react.renders', 'renders');
          counted('react.commits', 'commits');
          counted('tree.findParent', 'findParent');
          counted('tree.subtreeIds', 'subtreeIds');
        }
        const k = `${p}.${kind}`;
        m.ms(`${k}.commitMs`, median(got.commitMs));
        if (kind !== 'edit') m.ms(`${k}.paintMs`, median(got.paintMs));
        m.ms(`${k}.layersMs`, median(got.layersMs));
        for (const name of ['rowRenders', 'layersRenders', 'renders', 'commits', 'findParent', 'subtreeIds'])
          if (got[name].length) m.count(`${k}.${name}`, median(got[name]));
      }
      if (typeof rows === 'number') m.count(`${p}.rows`, rows);
    }
    return m;
  }
};

// ---------------------------------------------------------------------------
// chat
// ---------------------------------------------------------------------------

/**
 * The conversations the chat scenario works in, each seeded with earlier turns, keyed by how many messages its log
 * holds while the reply streams (the earlier ones, the request and the reply).
 */
export const CHAT_CASES = [
  { key: 'at6', id: 'c_perfshort', title: 'Benchmark: a short conversation', earlier: 4 },
  { key: 'at100', id: 'c_perflong', title: 'Benchmark: a long conversation', earlier: 98 }
] as const;
export type ChatCaseKey = (typeof CHAT_CASES)[number]['key'];

/** What is typed into the composer, one key at a time, before it is sent. */
export const CHAT_TYPED = 'Which pages still need a hero image, and what would suit each one?';
/** The streamed reply's first and last sentences, which the check finds on screen while it streams and once it ends. */
export const chatReplyFirst = (key: string) => `Here is what I found on your site (${key}).`;
export const chatReplyLast = (key: string) => `That is everything for this question (${key}).`;
/**
 * Sentences from the middle and near the end of the reply, each checked on screen while the run is still going: a
 * reply that showed its start and then stopped taking pieces until its end would pass the first and last checks.
 */
export const CHAT_REPLY_CHECKPOINTS = ['Here is how the pages compare today:', 'If you would like, I can add an image block'];
/** The reply comes in pieces of this many characters, one every CHAT_FRAME_MS, as a model streaming tokens would. */
const CHAT_PIECE = 4;
const CHAT_FRAME_MS = 8;

/** A long answer as a model writes one: paragraphs, a list and a table of Markdown, about 2,400 characters. */
export function chatReply(key: string): string {
  const pages = ['Home', 'About', 'Services', 'Pricing', 'Team', 'Contact', 'Blog', 'Careers'];
  return [
    chatReplyFirst(key),
    '',
    'Most of your pages already open with a strong image, but a few start with text alone. A hero image sets the tone before anyone reads a word, so these are worth fixing first:',
    '',
    ...pages
      .slice(0, 5)
      .map(
        (p, i) =>
          `${i + 1}. **${p}**: the opening section has a heading and a short paragraph, but no image. A photo of ${['your team at work', 'the studio itself', 'a finished project', 'a happy client', 'the people behind the work'][i]} would suit it, cropped wide so the heading stays readable.`
      ),
    '',
    'Here is how the pages compare today:',
    '',
    '| Page | Hero image | Words above the fold |',
    '| --- | --- | ---: |',
    ...pages.map((p, i) => `| ${p} | ${i < 5 ? 'none' : '`hero-' + p.toLowerCase() + '.jpg`'} | ${40 + i * 7} |`),
    '',
    'A few things to keep in mind as you choose them:',
    '',
    '- Use the same aspect ratio on every page, so the layout does not jump as visitors move around.',
    '- Keep faces and text away from the edges: on a phone the image is cropped to its middle.',
    '- Write alt text that says what the picture shows, not what it is for. "Two designers sketching at a long table" tells a screen reader user far more than "hero image".',
    '- Prefer one strong photo to a slideshow. Most visitors never see the second slide.',
    '',
    'If you would like, I can add an image block to each of those five sections and leave the picture for you to choose from the library. Ask in Edit mode and I will make the change as one step you can undo.',
    '',
    chatReplyLast(key)
  ].join('\n');
}

/** Earlier turns of a conversation, alternating questions answered and edits made, as stored ones are. */
export function chatSeed(c: (typeof CHAT_CASES)[number], fixture: FixtureFacts): Conversation {
  const messages: ChatMessage[] = [];
  const at = (i: number) => new Date(Date.UTC(2026, 0, 5, 9, 0, i * 20)).toISOString();
  const context = { pageId: fixture.homePageId, pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280 };
  for (let turn = 0; messages.length < c.earlier; turn++) {
    const ask = turn % 2 === 0;
    const runId = `run_seed${turn}`;
    messages.push({
      id: `m_${c.key}u${turn}`,
      role: 'user',
      text: ask
        ? `Question ${turn + 1}: what does the ${['header', 'footer', 'hero', 'pricing table'][turn % 4]} say on the home page, and is it clear enough for a new visitor?`
        : `Edit ${turn + 1}: make the ${['header', 'footer', 'hero', 'pricing table'][turn % 4]} heading shorter and friendlier.`,
      time: at(turn * 2),
      context: { ...context, ...(ask ? { mode: 'ask' as const } : { scope: 'page' as const }) },
      runId
    });
    const summary = ask
      ? `The ${['header', 'footer', 'hero', 'pricing table'][turn % 4]} reads well. It says **what you do** in one line and names the city, which helps local visitors.\n\nTwo small things could help:\n\n- The second sentence repeats the first. Cutting it keeps the focus on the heading.\n- The button says "Learn more". "See our work" tells people where it goes.\n\nNothing on your site was changed.`
      : `Shortened the heading to "Good design, made simple" and kept its style. The rest of the section is as it was.`;
    messages.push({
      id: `m_${c.key}a${turn}`,
      role: 'assistant',
      text: ask ? summary : '',
      time: at(turn * 2 + 1),
      runId,
      model: { provider: 'local', id: 'test-model', label: 'test-model' },
      activities: [
        { id: `a_${turn}_1`, label: 'Read the Home page', status: 'done', tool: 'read_page' },
        {
          id: `a_${turn}_2`,
          label: ask ? 'Looked at the section' : 'Changed the heading',
          status: 'done',
          tool: ask ? 'read_page' : 'update_selected_props'
        }
      ],
      result: {
        status: ask ? 'no-changes' : 'completed',
        summary,
        changes: ask ? [] : [{ label: 'Home → Split hero: Heading', pageId: fixture.homePageId, nodeId: fixture.heroId }],
        validation: [],
        checks: [],
        canUndo: false,
        ...(ask ? { ask: true } : {})
      }
    } as ChatMessage);
  }
  return { id: c.id, title: c.title, named: true, createdAt: at(0), messages: messages.slice(0, c.earlier) };
}

/**
 * The editor page's own work so far, as Chromium counts it for the page (CDP `Performance.getMetrics`): layouts and
 * style recalculations with their time, script time and the time of every task on its main thread, in ms. Carried on a
 * window's marks, so work moved out of the editor's spans (a layout left to the next frame) is still counted.
 */
const CHAT_WORK = [
  ['layouts', 'LayoutCount', 'Layouts', 'count'],
  ['layoutMs', 'LayoutDuration', 'LayoutMs', 'ms'],
  ['styles', 'RecalcStyleCount', 'Styles', 'count'],
  ['styleMs', 'RecalcStyleDuration', 'StyleMs', 'ms'],
  ['scriptMs', 'ScriptDuration', 'ScriptMs', 'ms'],
  ['taskMs', 'TaskDuration', 'TaskMs', 'ms']
] as const;

async function pageWork(
  send: (method: 'Performance.getMetrics') => Promise<{ metrics: Array<{ name: string; value: number }> }>
): Promise<PerfAttrs> {
  const { metrics } = await send('Performance.getMetrics');
  const of = new Map(metrics.map((x) => [x.name, x.value]));
  const attrs: PerfAttrs = {};
  for (const [attr, name, , unit] of CHAT_WORK) {
    const v = of.get(name);
    if (typeof v === 'number') attrs[attr] = unit === 'ms' ? v * 1000 : v;
  }
  return attrs;
}

/** The page's work between two marks that carry it; missing when either lacks a figure, never a false zero. */
function pageWorkMetrics(m: Collector, prefix: string, from: PerfRecord, to: PerfRecord) {
  for (const [attr, , suffix, unit] of CHAT_WORK) {
    const a = from.attrs?.[attr];
    const b = to.attrs?.[attr];
    if (typeof a !== 'number' || typeof b !== 'number') m.need(`${prefix}${suffix} (the page's ${attr} on both marks)`, undefined);
    else if (unit === 'ms') m.ms(`${prefix}${suffix}`, b - a);
    else m.count(`${prefix}${suffix}`, b - a);
  }
}

/** The chat panel's log, its composer and the button that lists earlier conversations. */
const chatLog = (win: Page) => win.locator('.chat-log');
const composer = (win: Page) => win.getByRole('textbox', { name: 'Message', exact: true });

export const chat: Scenario = {
  name: 'chat',
  after: 'open',
  description: 'In the AI panel, type a question and stream a long answer to it, in a conversation of 6 messages and in one of 100.',
  async run(ctx) {
    const { win, fixture } = ctx;
    const server = await new MockOpenAIServer().start();
    // The editor page's own work, read over each window (CHAT_WORK).
    let cdp: CDPSession | undefined;
    try {
      // The scripted model, in native tool mode so its text streams as it comes; untimed, as are the seeded
      // conversations (stored where the app keeps them, a folder it does not watch) and the reload that takes the setting.
      await win.evaluate(
        (url) =>
          (globalThis as unknown as EditorPage).builder.app.setSettings({
            ai: {
              provider: 'local',
              models: { local: 'test-model' },
              local: { baseURL: url, allowRemote: false, toolMode: 'native', contextWindow: 131_072 }
            }
          } as never),
        server.baseURL
      );
      const chatDir = join(ctx.projectDir, '.siteorigin', 'sessions', 'chat');
      mkdirSync(chatDir, { recursive: true });
      for (const c of CHAT_CASES) writeFileSync(join(chatDir, `${c.id}.json`), JSON.stringify(chatSeed(c, fixture)));
      await win.reload();
      await win.locator('.editor').waitFor({ timeout: 60_000 });
      await preview(win).locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 60_000 });
      await showAi(win);
      await composer(win).waitFor({ timeout: 15_000 });
      cdp = await win.context().newCDPSession(win);
      await cdp.send('Performance.enable', { timeDomain: 'threadTicks' });
      const session = cdp;
      const work = () => pageWork((method) => session.send(method));
      await ctx.mark('scenario.start', { scenario: 'chat' });
      for (const c of CHAT_CASES) {
        // Open the conversation from the conversation switcher, as a person does, and ask rather than edit.
        await win.getByRole('button', { name: /^Conversations and branches/ }).click();
        await win
          .getByRole('treeitem', { name: new RegExp(`^${c.title}`) })
          .first()
          .click();
        await win.waitForFunction(
          (n) => [...(globalThis as unknown as DomPage).document.querySelectorAll('.chat-log [data-message-id]')].length === n,
          c.earlier,
          { timeout: 30_000 }
        );
        const mode = win.getByRole('button', { name: /^What your next message does: Edit/ });
        if (await mode.count()) {
          await mode.first().click();
          await win.getByRole('menuitemradio', { name: /^Ask/ }).click();
        }
        expect(
          (await composer(win).getAttribute('placeholder')) === 'What would you like to know?',
          'the composer is not asking a question'
        );
        await composer(win).click();
        // Opening a conversation and choosing the mode save the workspace 300 ms later: that lands before typing starts.
        await sleep(WORKSPACE_SAVE_WAIT_MS);
        await ctx.mark('chat.typeStart', { at: c.key, ...(await work()) });
        await win.keyboard.type(CHAT_TYPED);
        const typedWork = await work();
        expect((await composer(win).inputValue()) === CHAT_TYPED, 'the composer does not hold what was typed');
        await ctx.mark('chat.typeEnd', { at: c.key, ...typedWork });
        const reply = chatReply(c.key);
        server.script(textReply(reply, { size: CHAT_PIECE, frameMs: CHAT_FRAME_MS }));
        await ctx.mark('chat.streamStart', { at: c.key, ...(await work()) });
        await win.keyboard.press('Enter');
        // The reply shows as it streams: its first sentence, then one from the middle and one near the end, each on
        // screen while the run is still going and before its last sentence has arrived.
        const last = chatReplyLast(c.key);
        for (const part of [chatReplyFirst(c.key), ...CHAT_REPLY_CHECKPOINTS]) {
          const streaming = await win
            .waitForFunction(
              ({ part, last }) => {
                const doc = (globalThis as unknown as DomPage).document;
                const t = [...doc.querySelectorAll('.chat-log .msg-ai')].at(-1)?.textContent ?? '';
                return !!doc.querySelector('.run-strip') && t.includes(part) && !t.includes(last);
              },
              { part, last },
              { timeout: 30_000, polling: 'raf' }
            )
            .then(
              () => true,
              () => false
            );
          expect(streaming, `the reply was not shown as it streamed: “${part}” was not on screen before it ended`);
        }
        await win.waitForFunction(
          ({ last }) => {
            const doc = (globalThis as unknown as DomPage).document;
            return (
              !doc.querySelector('.run-strip') &&
              ([...doc.querySelectorAll('.chat-log .msg-ai')].at(-1)?.querySelector('.reply-text')?.textContent ?? '').includes(last)
            );
          },
          { last },
          { timeout: 60_000 }
        );
        const shown = await chatLog(win).locator('[data-message-id]').count();
        expect(shown === c.earlier + 2, `the conversation shows ${shown} messages, not ${c.earlier + 2}`);
        expect((await composer(win).inputValue()) === '', 'the composer still holds the sent message');
        // The finished turn is saved with the conversation: the request as typed, the answer whole.
        const file = join(chatDir, `${c.id}.json`);
        const saved = async () => {
          const end = Date.now() + 15_000;
          for (;;) {
            const conv = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Conversation) : null;
            if ((conv && conv.messages.length === c.earlier + 2) || Date.now() >= end) return conv;
            await sleep(100);
          }
        };
        const conv = await saved();
        expect(
          conv?.messages.length === c.earlier + 2,
          `the conversation was saved with ${conv?.messages.length} messages, not ${c.earlier + 2}`
        );
        expect(
          conv.id === c.id && conv.messages.slice(0, c.earlier).every((m, i) => m.id === `m_${c.key}${i % 2 ? 'a' : 'u'}${i >> 1}`),
          'the conversation was saved without its earlier messages'
        );
        const [asked, answered] = conv.messages.slice(-2);
        expect(asked.role === 'user' && asked.text === CHAT_TYPED, 'the saved request is not what was typed');
        expect(
          answered.role === 'assistant' && answered.result?.summary.trim() === reply.trim() && answered.text.trim() === reply.trim(),
          'the saved answer is not the reply that streamed'
        );
        const ids = await chatLog(win)
          .locator('[data-message-id]')
          .evaluateAll((els) =>
            els.slice(-2).map((el) => (el as unknown as { dataset: Record<string, string | undefined> }).dataset.messageId)
          );
        expect(ids[0] === asked.id && ids[1] === answered.id, 'the log does not show the request and answer that were saved');
        await sleep(ctx.settleMs);
        await ctx.mark('chat.streamEnd', { at: c.key, ...(await work()) });
      }
      await ctx.mark('scenario.end', { scenario: 'chat' });
      await ctx.waitTrace(
        (t) => !!t.first('scenario.end', forScenario('chat', 'renderer')) && !!t.first('scenario.end', forScenario('chat', 'main'))
      );
    } finally {
      await cdp?.detach().catch(() => undefined);
      await server.stop();
    }
  },
  measure(trace) {
    const m = new Collector();
    for (const c of CHAT_CASES) {
      const mark = (name: string, proc: 'main' | 'renderer') =>
        m.need(
          `${name} (${c.key}, ${proc})`,
          trace.first(name, (r) => r.proc === proc && r.attrs?.at === c.key)
        );
      const p = `chat.${c.key}`;
      // Typing: every keystroke's update, React's render and commit included; what rendered while it was typed.
      const typeStart = mark('chat.typeStart', 'renderer');
      const typeEnd = mark('chat.typeEnd', 'renderer');
      if (typeStart && typeEnd) {
        const keys = trace.all('chat.keystroke', inProc('renderer'), typeStart.t, typeEnd.t);
        // One span per key typed: fewer is a trace that lost some, never a faster run.
        if (keys.length !== CHAT_TYPED.length) m.need(`chat.keystroke spans (${c.key}: ${keys.length} of ${CHAT_TYPED.length})`, undefined);
        else {
          m.count(`${p}.keystrokes`, keys.length);
          m.ms(`${p}.keyMs`, median(keys.map((k) => k.ms ?? NaN)));
        }
        commits(m, trace, `${p}.keyCommits`, typeStart, typeEnd);
        m.count(`${p}.keyMessageRenders`, counter(typeEnd, 'chat.messageRenders') - counter(typeStart, 'chat.messageRenders'));
        m.count(`${p}.keyTextParses`, counter(typeEnd, 'chat.textParses') - counter(typeStart, 'chat.textParses'));
        m.count(`${p}.keyRenders`, counter(typeEnd, 'react.renders') - counter(typeStart, 'react.renders'));
        pageWorkMetrics(m, `${p}.key`, typeStart, typeEnd);
      }
      // Streaming: what main sent for the reply, and what the editor did with each event.
      const mainStart = mark('chat.streamStart', 'main');
      const mainEnd = mark('chat.streamEnd', 'main');
      const sent = mainStart && mainEnd ? counter(mainEnd, 'ipc.aiEvent.sends') - counter(mainStart, 'ipc.aiEvent.sends') : NaN;
      if (mainStart && mainEnd) {
        m.count(`${p}.events`, sent);
        if (counter(mainEnd, 'ipc.aiEvent.unsized') !== counter(mainStart, 'ipc.aiEvent.unsized'))
          m.need(`${p}.eventBytes (an event whose size could not be told)`, undefined);
        else m.count(`${p}.eventBytes`, counter(mainEnd, 'ipc.aiEvent.bytes') - counter(mainStart, 'ipc.aiEvent.bytes'), 'bytes');
        m.ms(`${p}.mainStallMax`, stallMax(trace, mainStart, mainEnd));
      }
      const streamStart = mark('chat.streamStart', 'renderer');
      const streamEnd = mark('chat.streamEnd', 'renderer');
      if (streamStart && streamEnd) {
        const events = trace.all('chat.aiEvent', inProc('renderer'), streamStart.t, streamEnd.t);
        // The editor handles every event main sent for the reply: fewer is a trace that lost some.
        if (!events.length || (Number.isFinite(sent) && events.length !== sent))
          m.need(`chat.aiEvent spans (${c.key}: ${events.length} of ${sent} sent)`, undefined);
        else {
          m.count(`${p}.eventsHandled`, events.length);
          m.ms(`${p}.eventMs`, median(events.map((e) => e.ms ?? NaN)));
          m.ms(
            `${p}.eventMsTotal`,
            events.reduce((n, e) => n + (e.ms ?? NaN), 0)
          );
          // Until the editor had handled the reply's last event.
          m.ms(`${p}.replyMs`, events.at(-1)!.t - streamStart.t);
        }
        commits(m, trace, `${p}.streamCommits`, streamStart, streamEnd);
        m.count(`${p}.streamMessageRenders`, counter(streamEnd, 'chat.messageRenders') - counter(streamStart, 'chat.messageRenders'));
        m.count(`${p}.streamTextParses`, counter(streamEnd, 'chat.textParses') - counter(streamStart, 'chat.textParses'));
        // The reply's text read into blocks, and its blocks drawn: what is left once its finished blocks settle (#4306). A
        // build that never counted them goes without them, never with a false zero, and keeps the case's other metrics.
        for (const [name, metric] of [
          ['chat.textParsedChars', 'streamTextParsedChars'],
          ['chat.textBlockRenders', 'streamTextBlockRenders']
        ] as const)
          if (streamEnd.c?.[name] !== undefined) m.count(`${p}.${metric}`, counter(streamEnd, name) - counter(streamStart, name));
        m.count(`${p}.streamRenders`, counter(streamEnd, 'react.renders') - counter(streamStart, 'react.renders'));
        pageWorkMetrics(m, `${p}.stream`, streamStart, streamEnd);
      }
    }
    return m;
  }
};

// ---------------------------------------------------------------------------
// aiEdit
// ---------------------------------------------------------------------------

/**
 * Two requests that change the site, one after the other: the first after the project opened, the second with nothing
 * changed since the first ended. Each asks the scripted model to change the selected home hero's Heading, which it
 * does with one tool call before it finishes.
 */
export const AI_EDIT_CASES = [
  { key: 'first', heading: 'Assistant heading one', done: 'Changed the hero heading to the first one.' },
  { key: 'second', heading: 'Assistant heading two', done: 'Changed the hero heading to the second one.' }
] as const;

/** The model turns each request takes: the edit, then the finish. */
const AI_EDIT_TURNS = 2;

/** The Svelte files the website has for `state`, by path: every one a build check looks at, whether it compiles it again or not. */
const svelteFiles = (state: ProjectState) =>
  new Map([...generateProject(state, { instrument: false })].filter(([p]) => p.endsWith('.svelte')));

/** The composer's scope chip, inside `win.waitForFunction`. */
type ScopeChip = DomElement & { getAttribute(name: string): string | null };

export const aiEdit: Scenario = {
  name: 'aiEdit',
  after: 'open',
  description: 'In the AI panel, with the home hero selected, ask twice for its Heading to change, the scripted model doing it each time.',
  async run(ctx) {
    const { win, fixture } = ctx;
    const server = await new MockOpenAIServer().start();
    try {
      // The scripted model, answering as the driver's does (constrained JSON); untimed, with the reload that takes it.
      await win.evaluate(
        (url) =>
          (globalThis as unknown as EditorPage).builder.app.setSettings({
            ai: {
              provider: 'local',
              models: { local: 'test-model' },
              local: { baseURL: url, allowRemote: false, toolMode: 'constrained-json', contextWindow: 131_072 }
            }
          } as never),
        server.baseURL
      );
      await win.reload();
      await win.locator('.editor').waitFor({ timeout: 60_000 });
      await preview(win).locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 60_000 });
      // The hero is what each request is about: selected in Layers, as a person picks it.
      await win.getByRole('button', { name: 'Layers', exact: true }).first().click();
      await win.getByRole('treeitem', { name: HERO_NAME }).first().click();
      await showAi(win);
      await composer(win).waitFor({ timeout: 15_000 });
      const mode = win.getByRole('button', { name: /^What your next message does: Ask/ });
      if (await mode.count()) {
        await mode.first().click();
        await win.getByRole('menuitemradio', { name: /^Edit/ }).click();
      }
      const about = await win
        .waitForFunction(
          (name) => {
            const chip = (globalThis as unknown as DomPage).document.querySelector('.composer .scope-chip') as ScopeChip | null;
            return `${chip?.getAttribute('aria-label') ?? ''} ${chip?.textContent ?? ''}`.includes(name);
          },
          HERO_NAME,
          { timeout: 15_000 }
        )
        .then(
          () => true,
          () => false
        );
      expect(about, `the composer is not about the selected ${HERO_NAME}`);
      // Choosing the panel, the selection and the mode save the workspace 300 ms later: that lands before the first request.
      await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
      await ctx.mark('scenario.start', { scenario: 'aiEdit' });
      const posts = () => server.requests.filter((r) => r.method === 'POST');
      for (const c of AI_EDIT_CASES) {
        const before = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
        expect(before, 'no project is open');
        const asked = posts().length;
        server.script(
          envelopeReply('update_selected_props', { props: { heading: c.heading } }, 'Changing the heading'),
          envelopeReply('finish', { message: c.done })
        );
        await composer(win).fill(`Make the hero heading say “${c.heading}”`);
        await ctx.mark('aiEdit.send', { at: c.key });
        await composer(win).press('Enter');
        // The run is over once the strip has gone and the reply says what it did.
        await win.waitForFunction(
          (done) => {
            const doc = (globalThis as unknown as DomPage).document;
            return (
              !doc.querySelector('.run-strip') && ([...doc.querySelectorAll('.chat-log .msg-ai')].at(-1)?.textContent ?? '').includes(done)
            );
          },
          c.done,
          { timeout: 120_000 }
        );
        // Every model turn was about the selected hero, and there were as many as the script has.
        const sent = posts().slice(asked);
        expect(sent.length === AI_EDIT_TURNS, `the request took ${sent.length} model turns, not ${AI_EDIT_TURNS}`);
        expect(JSON.stringify(sent[0].body).includes(fixture.heroId), 'the request did not name the selected hero to the model');
        // The run finished as a completed change whose checks, the build's among them, passed.
        const { active } = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.ai.conversations());
        const reply = active.messages.at(-1);
        expect(
          reply?.role === 'assistant' && reply.result?.status === 'completed',
          `the request ended ${reply?.result?.status ?? 'without a result'}, not completed`
        );
        const checks = reply.result!.checks ?? [];
        expect(reply.result!.summary.includes(c.done), 'the reply is not the scripted model’s summary');
        expect(
          checks.some((k) => k.status === 'pass' && /build/.test(k.text)),
          'the result does not say the build was checked'
        );
        expect(!checks.some((k) => k.status !== 'pass' && /build/.test(k.text)), 'the result reports a build problem');
        // The change is in the project, on disk and in the preview.
        await preview(win).getByRole('heading', { name: c.heading, exact: true, level: 1 }).first().waitFor({ timeout: 60_000 });
        const after = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
        expect(
          after && after.revision > before.revision,
          `the request left the project at revision ${after?.revision}, from ${before.revision}`
        );
        expect(
          findHeading(after.state.pages[fixture.homePageId], fixture.heroId)?.heading === c.heading,
          'the project does not hold the new heading on the home hero'
        );
        const doc = join(ctx.projectDir, 'siteorigin', 'pages', `${fixture.homePageId}.json`);
        const saved = existsSync(doc) ? (JSON.parse(readFileSync(doc, 'utf8')) as unknown) : null;
        expect(
          findHeading(saved, fixture.heroId)?.heading === c.heading,
          'the home page’s document on disk does not hold the new heading on the home hero'
        );
        await sleep(ctx.settleMs);
        await ctx.mark('aiEdit.end', { at: c.key });
        // Every build check of the run looked at every Svelte file the website has, before the change and after it,
        // and those after the change compiled, both ways, at least every file it changed (an outcome kept from
        // before the change would be stale).
        const was = svelteFiles(before.state);
        const now = svelteFiles(after.state);
        const files = now.size;
        expect(was.size === files && [...now.keys()].every((p) => was.has(p)), 'the change added or removed a Svelte file');
        const changed = [...now].filter(([p, source]) => was.get(p) !== source).length;
        expect(changed > 0, 'the change changed no Svelte file');
        const atKey = (r: PerfRecord) => r.proc === 'main' && r.attrs?.at === c.key;
        const t = await ctx.waitTrace((t) => !!t.first('aiEdit.end', atKey));
        const from = t.first('aiEdit.send', atKey)?.t ?? Infinity;
        const builds = t.all('ai.compile', inProc('main'), from, t.first('aiEdit.end', atKey)?.t);
        expect(builds.length >= 2, `the request checked the build ${builds.length} times, not before and after its change`);
        for (const b of builds)
          expect(
            delta(b, 'compile.files') === files,
            `a build check looked at ${delta(b, 'compile.files')} of the website's ${files} Svelte files`
          );
        const compiledAfter = builds.slice(1).reduce((n, b) => n + delta(b, 'compile.svelte'), 0);
        expect(
          compiledAfter >= 2 * changed,
          `the checks after the change compiled ${compiledAfter} times, fewer than both builds of the ${changed} Svelte files it changed`
        );
      }
      await ctx.mark('scenario.end', { scenario: 'aiEdit' });
      await ctx.waitTrace(
        (t) => !!t.first('scenario.end', forScenario('aiEdit', 'renderer')) && !!t.first('scenario.end', forScenario('aiEdit', 'main'))
      );
    } finally {
      await server.stop();
    }
  },
  measure(trace) {
    const m = new Collector();
    for (const c of AI_EDIT_CASES) {
      const p = `aiEdit.${c.key}`;
      const begin = m.need(
        `aiEdit.send (${c.key}, main)`,
        trace.first('aiEdit.send', (r) => r.proc === 'main' && r.attrs?.at === c.key)
      );
      const end = m.need(
        `aiEdit.end (${c.key}, main)`,
        trace.first('aiEdit.end', (r) => r.proc === 'main' && r.attrs?.at === c.key)
      );
      if (!begin || !end) continue;
      const within = (name: string, from: number) => m.need(`${name} (${c.key})`, trace.first(name, inProc('main'), from, end.t));
      const sent = within('ai.send', begin.t);
      if (!sent) continue;
      const runEnd = within('ai.runEnd', sent.t);
      const model = within('ai.modelRequest', sent.t);
      const adapter = within('ai.adapterReady', sent.t);
      if (!runEnd || !model || !adapter) continue;
      // The compile before the first model turn is the run's starting build; those after it, its checks.
      const compiles = trace.all('ai.compile', inProc('main'), sent.t, runEnd.t);
      const startCompile = m.need(
        `ai.compile before the first model turn (${c.key})`,
        compiles.find((r) => r.t <= model.t)
      );
      const checks = compiles.filter((r) => r.t > model.t);
      if (!checks.length) m.need(`ai.compile after the first model turn (${c.key})`, undefined);
      // Send to the first model turn, in its phases: the adapter prepared, the run set up (the project taken), the
      // starting build, and the request put together after it.
      m.since(`${p}.toModel`, sent, model);
      m.since(`${p}.toAdapter`, sent, adapter);
      if (startCompile) {
        m.ms(`${p}.toCompile`, startCompile.t - (startCompile.ms ?? NaN) - adapter.t);
        m.span(`${p}.startCompile`, startCompile);
        m.ms(`${p}.compileToModel`, model.t - startCompile.t);
        m.count(`${p}.startFiles`, delta(startCompile, 'compile.files'));
        m.count(`${p}.startCompiled`, delta(startCompile, 'compile.svelte'));
      }
      m.ms(
        `${p}.checkCompile`,
        checks.reduce((n, r) => n + (r.ms ?? NaN), 0)
      );
      m.count(
        `${p}.checkCompiled`,
        checks.reduce((n, r) => n + delta(r, 'compile.svelte'), 0)
      );
      m.count(`${p}.compiles`, compiles.length);
      m.count(`${p}.modelTurns`, trace.all('ai.modelRequest', inProc('main'), sent.t, runEnd.t).length);
      m.since(`${p}.runMs`, sent, runEnd);
      m.ms(`${p}.mainStallMax`, stallMax(trace, sent, runEnd));
    }
    return m;
  }
};

// ---------------------------------------------------------------------------
// export, exportAgain
// ---------------------------------------------------------------------------

/** Every file under `dir`, as paths relative to it with forward slashes. */
function filesUnder(dir: string, base = ''): string[] {
  return readdirSync(join(dir, base), { withFileTypes: true }).flatMap((e) => {
    const rel = base ? `${base}/${e.name}` : e.name;
    return e.isDirectory() ? filesUnder(dir, rel) : e.isFile() ? [rel] : [];
  });
}

/** Text as an HTML page shows it, for the few character references Svelte writes. */
const htmlText = (html: string) =>
  html
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

/** Markup and code only the editor's preview carries (controller.ts's own checks look for the same). */
const EDITOR_ONLY = /data-so-(ctx|node|part)|siteorigin-bridge/;

/** A span's start, on the trace's clock. */
const startOf = (r: PerfRecord | undefined) => (r && typeof r.ms === 'number' ? r.t - r.ms : undefined);

/** The folder exports are made in, beside the iteration's project. */
const exportsFolder = (ctx: ScenarioContext) => join(dirname(ctx.projectDir), 'exports');

/** The Export dialog open on Website files, the card ready and the folder chooser answered with `parent`. */
async function websiteExportReady(
  ctx: ScenarioContext,
  parent: string
): Promise<{ modal: Locator; card: Locator; before: NonNullable<Snapshot>; earlier: Set<string> }> {
  const { win, app } = ctx;
  const before = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
  expect(before, 'no project is open');
  const earlier = new Set(before.recentExports.map((e) => e.path));
  await win.locator('.toolbar').getByRole('button', { name: 'Publish', exact: true }).first().click();
  const modal = win.locator('.modal');
  await modal.getByRole('tab', { name: 'Export files' }).click();
  const card = modal.getByRole('button', { name: /Website files, ready to upload/ });
  await card.waitFor({ timeout: 30_000 });
  for (let end = Date.now() + 30_000; (await card.getAttribute('aria-disabled')) === 'true';) {
    expect(Date.now() < end, 'the Website files card never became available');
    await sleep(100);
  }
  const answer: DesktopCall = { op: 'setAnswers', answers: [{ dialog: 'open', selection: 'folder', paths: [parent] }], request: null };
  const set = (await app.evaluate(desktopInMain, answer)) as { error?: string };
  if (set.error) throw new Error(`The folder chooser could not be answered: ${set.error}`);
  return { modal, card, before, earlier };
}

/** The dialog's result once the export has ended: a status when it finished, an alert when it stopped. */
async function websiteExportResult(modal: Locator): Promise<Locator> {
  const result = modal.locator('.export-result');
  await result.first().waitFor({ timeout: SCENARIO_EXPORT_MS });
  return result.first();
}

/**
 * The export the dialog reported, checked: it says it exported the fixture's pages and entries, it is listed as a new
 * website folder in `parent`, made from the revision it started on, and the folder holds a page for every page and
 * entry, the home hero's `heading`, and nothing of the editor's. Returns the folder's files and bytes.
 */
async function checkWebsiteExport(
  ctx: ScenarioContext,
  result: Locator,
  before: NonNullable<Snapshot>,
  earlier: Set<string>,
  parent: string,
  heading = ctx.fixture.heading
): Promise<{ files: number; bytes: number }> {
  const { win, fixture } = ctx;
  const said = (await result.innerText()).trim();
  expect(
    (await result.getAttribute('role')) === 'status' && said.startsWith(`Exported ${fixture.pages} pages`),
    `the export did not finish: ${said.split('\n')[0]}`
  );
  if (fixture.entries)
    expect(
      said.includes(`${fixture.entries} entries`),
      `the export did not publish the fixture's ${fixture.entries} entries: ${said.split('\n')[0]}`
    );
  const after = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
  expect(after, 'no project is open');
  const made = after.recentExports[0];
  expect(made && !earlier.has(made.path) && dirname(made.path) === parent, 'the export was not listed as a new folder in the chosen place');
  expect(!made.browserCheck, 'the export left pages unchecked');
  expect(made.kind === 'site' && made.format === 'folder', `the export listed is a ${made.kind} ${made.format}, not a website folder`);
  // Made from the revision it started on (recording the addresses it published may move the project on after).
  expect(made.revision === before.revision, `the export was made from revision ${made.revision}, not the ${before.revision} it started on`);
  // The website, on disk: every page and entry, the home page's hero, and nothing of the editor's.
  expect(existsSync(made.path), 'the exported folder is not there');
  const files = filesUnder(made.path);
  const pagesBuilt = files.filter((f) => f === 'index.html' || f.endsWith('/index.html')).length;
  expect(
    pagesBuilt >= fixture.pages + fixture.entries,
    `the website has ${pagesBuilt} pages, fewer than the fixture's ${fixture.pages} pages and ${fixture.entries} entries`
  );
  const home = join(made.path, 'index.html');
  expect(
    existsSync(home) && htmlText(readFileSync(home, 'utf8')).includes(heading),
    'the exported home page does not show the home hero’s heading'
  );
  let bytes = 0;
  for (const f of files) {
    expect(!/(^|\/)(node_modules|\.siteorigin|\.svelte-kit)(\/|$)/.test(f), `the website carries ${f}`);
    const body = readFileSync(join(made.path, f));
    bytes += body.length;
    if (/\.(html|js)$/.test(f)) expect(!EDITOR_ONLY.test(body.toString('utf8')), `the website carries editor-only markup in ${f}`);
  }
  return { files: files.length, bytes };
}

/** The Export dialog closed, as a person leaves it, so what comes next starts from the editor. */
async function closeExportDialog(modal: Locator): Promise<void> {
  await modal.getByRole('button', { name: 'Close', exact: true }).last().click();
  await modal.waitFor({ state: 'detached', timeout: 15_000 });
}

/**
 * Export the website as a folder from the Export dialog, as a person does: open the dialog, choose Website files, pick
 * a folder (the chooser answered through the driver), and wait for the dialog to say what it exported. `exportAgain`
 * does it once more with nothing changed, into a second folder beside the first.
 */
function exportScenario(name: 'export' | 'exportAgain', after: 'open' | 'export'): Scenario {
  return {
    name,
    after,
    description:
      after === 'open'
        ? 'Export the website as a folder from the Export dialog, to the dialog saying it is done.'
        : 'Export the website again with nothing changed, into a second folder.',
    async run(ctx) {
      const parent = exportsFolder(ctx);
      if (name === 'export') {
        rmSync(parent, { recursive: true, force: true });
        mkdirSync(parent, { recursive: true });
      }
      const { modal, card, before, earlier } = await websiteExportReady(ctx, parent);
      // Opening the dialog may set off a workspace save: it lands before the export starts, not in it.
      await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
      await ctx.mark('scenario.start', { scenario: name });
      await card.click();
      const result = await websiteExportResult(modal);
      const { files, bytes } = await checkWebsiteExport(ctx, result, before, earlier, parent);
      // The fixtures have no drafts. Include the archive pages as well as every page and entry.
      await ctx.mark('export.output', { scenario: name, files, bytes, pages: reviewPages(before.state).length });
      await sleep(ctx.settleMs);
      await ctx.mark('scenario.end', { scenario: name });
      await ctx.waitTrace(
        (t) => !!t.first('scenario.end', forScenario(name, 'renderer')) && !!t.first('scenario.end', forScenario(name, 'main'))
      );
      await closeExportDialog(modal);
    },
    measure(trace) {
      const m = new Collector();
      const begin = m.need('scenario.start (main)', trace.first('scenario.start', forScenario(name, 'main')));
      const end = m.need('scenario.end (main)', trace.first('scenario.end', forScenario(name, 'main'), begin?.t));
      // This scenario's own export: never the one before or after it in the chain.
      const total = m.need(
        'controller.exportStatic',
        trace.first('controller.exportStatic', inProc('main'), begin?.t ?? Infinity, end?.t ?? -Infinity)
      );
      const from = startOf(total) ?? Infinity;
      const to = total?.t ?? -Infinity;
      const span = (n: string) => m.need(n, trace.first(n, inProc('main'), from, to));
      const stage = span('export.stage');
      const lock = span('export.lockHeld');
      // External installations are linked into the build. A local one is copied. Each export must do exactly one.
      const phases = [
        ...trace.all('export.copyTools', inProc('main'), from, to),
        ...trace.all('export.linkTools', inProc('main'), from, to)
      ];
      const tools = m.need('one of export.copyTools or export.linkTools', phases.length === 1 ? phases[0] : undefined);
      const build = span('export.build');
      const browser = span('export.verify.browser');
      const publish = span('export.publish');
      const cleanup = span('export.cleanup');
      const gap = (metric: string, a: PerfRecord | undefined, b: PerfRecord | undefined) => {
        const start = startOf(b);
        if (a && start !== undefined) m.ms(metric, start - a.t);
      };
      m.span(`${name}.total`, total);
      // Staging: the site's icons, then the snapshot taken under the writer lock, while no edit can land.
      m.span(`${name}.stage`, stage);
      m.span(`${name}.lockHeld`, lock);
      // The checks and asset passes on the staged copy, from the snapshot to setting up the website tools.
      gap(`${name}.assets`, stage, tools);
      m.span(`${name}.${tools?.name === 'export.linkTools' ? 'linkTools' : 'copyTools'}`, tools);
      m.span(`${name}.build`, build);
      // The built website's checks: its pages, its scripts, and its images cleaned again.
      gap(`${name}.verify`, build, publish);
      m.span(`${name}.browser`, browser);
      const checked = delta(browser, 'export.pagesChecked');
      m.count(`${name}.pagesChecked`, checked);
      m.span(`${name}.publish`, publish);
      // Recording the export and starting its preview.
      gap(`${name}.finish`, publish, cleanup);
      m.span(`${name}.cleanup`, cleanup);
      m.count(`${name}.filesRead`, delta(total, 'export.filesRead'));
      m.count(`${name}.bytesRead`, delta(total, 'export.bytesRead'), 'bytes');
      m.count(`${name}.lockFilesRead`, delta(lock, 'export.filesRead'));
      m.count(`${name}.lockBytesRead`, delta(lock, 'export.bytesRead'), 'bytes');
      m.count(`${name}.fileWrites`, delta(total, 'fs.writes'));
      // Files and links the export copied (cloned where the disk can): the snapshot of the source, and the website tools.
      m.count(`${name}.filesCopied`, delta(total, 'export.filesCopied'));
      m.count(`${name}.toolsCopied`, delta(tools, 'export.filesCopied'));
      const library = m.need('export.library', trace.first('export.library', inProc('main'), from, to));
      if (library) {
        m.count(`${name}.libraryFiles`, Number(library.attrs?.files));
        m.count(`${name}.libraryBytes`, Number(library.attrs?.bytes), 'bytes');
      }
      const output = m.need('export.output', trace.first('export.output', forScenario(name, 'main'), to, end?.t));
      if (output) {
        if (browser && (!checked || checked !== output.attrs?.pages)) m.need('one browser check per exported page', undefined);
        m.count(`${name}.outputFiles`, Number(output.attrs?.files));
        m.count(`${name}.outputBytes`, Number(output.attrs?.bytes), 'bytes');
      }
      m.ms(
        `${name}.mainStallMax`,
        total ? Math.max(0, ...trace.all('main.stall', inProc('main'), from, to).map((r) => r.ms ?? 0)) : undefined
      );
      return m;
    }
  };
}

/** How long one export may take before the scenario stops waiting for the dialog to say it is done. */
const SCENARIO_EXPORT_MS = 280_000;

export const exportSite = exportScenario('export', 'open');
export const exportAgain = exportScenario('exportAgain', 'export');

// ---------------------------------------------------------------------------
// publish, publishAgain, publishStatus
// ---------------------------------------------------------------------------

/** The fake host's token: long enough to be one of the secrets every published file is searched for. */
const PUBLISH_TOKEN = 'netlify-perf-token-0123456789abcdef';
/** The fake host's site, and the address it serves it at. */
const PUBLISH_SITE = {
  id: 'site-perf',
  name: 'perf-site',
  accountId: 'acc-perf',
  kind: 'site',
  url: 'https://perf-site.netlify.app/'
} as const;
/** How many times `publishStatus` brings the editor window to the front. */
export const PUBLISH_STATUS_FOCUSES = 10;
/** The gap between them: past the 500 ms the controller waits before it reads the publishing state again. */
const PUBLISH_STATUS_GAP_MS = 1200;
/** How long one publish may take before the scenario stops waiting for it. */
const SCENARIO_PUBLISH_MS = 280_000;

/** What the fake host has seen, as the main process keeps it. */
interface FakeHostSeen {
  deploys: number;
  /** Files it asked for and read, by their content, as Netlify asks only for contents it does not have. */
  uploads: number;
  uploadBytes: number;
  /** Files the last deployment listed, and their bytes. */
  listed: number;
  listedBytes: number;
  /** Pages (index.html files) the last deployment listed. */
  pages: number;
  /** The home page the last upload carried, as text. */
  home: string | null;
  /** Times it was asked which deployment it serves. */
  liveAsks: number;
}

const fakeHostSeen = (app: ElectronApplication): Promise<FakeHostSeen> =>
  app.evaluate(() => {
    const h = (globalThis as unknown as { __perfHost: FakeHostSeen }).__perfHost;
    return {
      deploys: h.deploys,
      uploads: h.uploads,
      uploadBytes: h.uploadBytes,
      listed: h.listed,
      listedBytes: h.listedBytes,
      pages: h.pages,
      home: h.home,
      liveAsks: h.liveAsks
    };
  });

/**
 * A fake Netlify in the main process, through the hosting test hook (src/main/hosting/test-hook.ts), never a live
 * provider: it asks for and reads (DeployFile.read, as the app's adapter uploads) only the contents it does not have
 * yet, by SHA-1 as Netlify does, and says which deployment it serves. A static site's page is asked for at its address
 * as a visitor would (#2815): the fake answers it.
 */
async function installFakeHost(ctx: ScenarioContext): Promise<void> {
  // The harness's transpiler names the adapter's methods with a helper of its own module, which a function evaluated
  // in the main process does not carry: one that keeps the function as it is stands in for it there.
  await ctx.app.evaluate(() => {
    (globalThis as Record<string, unknown>).__name ??= (target: unknown) => target;
  });
  await ctx.app.evaluate((_electron, site) => {
    type File = { path: string; sha1: string; size: number; read(): Promise<Buffer> };
    const hook = (globalThis as Record<symbol, unknown>)[Symbol.for('siteorigin.hostingTestHook')] as {
      use(provider: string, adapter: unknown): void;
      smokeFetch(f: unknown): void;
    };
    if (!hook) throw new Error('the hosting test hook is not installed: the app was not launched for a test');
    const have = new Set<string>();
    const host = {
      deploys: 0,
      uploads: 0,
      uploadBytes: 0,
      listed: 0,
      listedBytes: 0,
      pages: 0,
      home: null as string | null,
      liveAsks: 0,
      live: null as null | { deployId: string; deployedAt: string; url: string }
    };
    (globalThis as unknown as { __perfHost: typeof host }).__perfHost = host;
    hook.smokeFetch(async (url: string) =>
      new URL(url).pathname === '/'
        ? new Response('<!doctype html><title>Perf</title>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })
        : new Response('Not found', { status: 404, headers: { 'content-type': 'text/html' } })
    );
    const account = { id: site.accountId, name: 'Perf' };
    hook.use('netlify', {
      capabilities: { targets: { site: { modes: ['static'], env: false, domains: false } } },
      verifyToken: async () => ({ accounts: [account], user: 'Perf Example' }),
      listSites: async () => ({ accounts: [account], sites: [site], user: 'Perf Example' }),
      createSite: async () => site,
      liveDeployment: async () => {
        host.liveAsks++;
        return host.live;
      },
      deployFiles: async (_token: string, { files, onProgress }: { files: File[]; onProgress?: (done: number, total: number) => void }) => {
        host.listed = files.length;
        host.listedBytes = files.reduce((n, f) => n + f.size, 0);
        host.pages = files.filter((f) => f.path === 'index.html' || f.path.endsWith('/index.html')).length;
        host.home = null;
        let done = 0;
        for (const f of files) {
          if (!have.has(f.sha1)) {
            const bytes = await f.read();
            have.add(f.sha1);
            host.uploads++;
            host.uploadBytes += bytes.length;
            if (f.path === 'index.html') host.home = bytes.toString('utf8');
          }
          onProgress?.(++done, files.length);
        }
        host.deploys++;
        host.live = { deployId: `dep-${host.deploys}`, deployedAt: new Date().toISOString(), url: site.url };
        return { deployId: host.live.deployId, url: site.url };
      }
    });
  }, PUBLISH_SITE);
}

/** The fake host connected and chosen as the site the project publishes its static site to, its address the Public URL. */
async function bindFakeHost(ctx: ScenarioContext): Promise<void> {
  const { win } = ctx;
  const connected = await win.evaluate(
    (token) => (globalThis as unknown as EditorPage).builder.project.hostingConnect('netlify', token),
    PUBLISH_TOKEN
  );
  if (!connected.ok) throw new Error(`the fake host did not connect: ${connected.message}`);
  const bound = await win.evaluate(
    (site) =>
      (globalThis as unknown as EditorPage).builder.project.hostingSetBinding({
        provider: 'netlify',
        accountId: site.accountId,
        kind: 'site',
        siteId: site.id,
        siteName: site.name,
        mode: 'static'
      }),
    PUBLISH_SITE
  );
  if (!bound.ok) throw new Error(`the fake host's site was not chosen: ${bound.message}`);
  // The site's address as its Public URL, as the dialog sets it on a first publish (#2641).
  const baseUrl = PUBLISH_SITE.url.replace(/\/$/, '');
  const applied = await win.evaluate(
    (url) =>
      (globalThis as unknown as EditorPage).builder.project.apply(
        { operations: [{ type: 'site.update', baseUrl: url }] as never },
        { label: 'Public URL' }
      ),
    baseUrl
  );
  if (!applied.ok) throw new Error(`the Public URL was not set: ${'message' in applied ? applied.message : ''}`);
  const button = win.locator('.toolbar').getByTestId('publish-button');
  for (let end = Date.now() + 30_000; (await button.getAttribute('data-one-click')) !== 'true';) {
    if (Date.now() > end) throw new Error('the toolbar never offered to publish to the fake host in one click');
    await sleep(100);
  }
}

/** The toolbar's publishing state (#2649), once it reads `state`; false when it does not within `ms`. */
async function publishStateIs(win: Page, state: string, ms: number): Promise<boolean> {
  const chip = win.locator('.toolbar').getByTestId('publish-state');
  for (let end = Date.now() + ms; ;) {
    if ((await chip.count()) && (await chip.getAttribute('data-state')) === state) return true;
    if (Date.now() > end) return false;
    await sleep(100);
  }
}

/** The checks every publish's website passes at the host: a page for every page and entry, and the home hero's heading. */
function checkPublished(fixture: FixtureFacts, seen: FakeHostSeen) {
  expect(
    seen.pages >= fixture.pages + fixture.entries,
    `the host was given ${seen.pages} pages, fewer than the fixture's ${fixture.pages} pages and ${fixture.entries} entries`
  );
}

/**
 * Publish the website to a fake Netlify (never a live provider) from the toolbar's one-click Publish (#2650), to the
 * popover saying it is live: built and checked as an export is, every file listed, hashed and searched for the user's
 * secrets, and the files the host asks for uploaded. `publishAgain` publishes again from the Publish dialog with
 * nothing changed, which the host already serves, so nothing is sent (#2651).
 */
function publishScenario(name: 'publish' | 'publishAgain', after: 'open' | 'publish'): Scenario {
  return {
    name,
    after,
    deadlineMs: 10 * 60_000,
    description:
      name === 'publish'
        ? 'Publish the website to a fake Netlify from the toolbar, to the popover saying it is live.'
        : 'Publish again from the Publish dialog with nothing changed, to the dialog saying the live site is already up to date.',
    async run(ctx) {
      const { win, app, fixture } = ctx;
      if (name === 'publish') {
        await installFakeHost(ctx);
        await bindFakeHost(ctx);
      }
      const before = await fakeHostSeen(app);
      // The binding's and the Public URL's saves, and the workspace's, land before the publish starts.
      await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
      let done: Locator;
      if (name === 'publish') {
        await ctx.mark('scenario.start', { scenario: name });
        await win.locator('.toolbar').getByTestId('publish-button').click();
        done = win.getByTestId('publish-popover');
      } else {
        // Up to date, the toolbar has only the Live state: Publish again is the dialog's.
        await win.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+e`);
        const dialog = win.getByRole('dialog', { name: 'Publish your website' });
        await dialog.waitFor({ timeout: 15_000 });
        const tab = dialog.getByRole('tab', { name: 'Publish to web' });
        if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
        const go = dialog.getByTestId('publish-target').getByRole('button', { name: /^Publish(?: again)?$/ });
        await go.waitFor({ timeout: 15_000 });
        await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
        await ctx.mark('scenario.start', { scenario: name });
        await go.click();
        done = dialog.getByTestId('publish-outcome');
      }
      const want = name === 'publish' ? 'live' : 'up-to-date';
      let outcome: string | null = null;
      for (let end = Date.now() + SCENARIO_PUBLISH_MS; ;) {
        outcome = (await done.count()) ? await done.first().getAttribute('data-outcome') : null;
        if (outcome && outcome !== 'busy' && outcome !== 'running') break;
        if (Date.now() > end) break;
        await sleep(100);
      }
      if (outcome !== want && name === 'publish' && (await done.getByRole('button', { name: 'View details' }).count())) {
        // What went wrong, as the dialog says it in full.
        await done.getByRole('button', { name: 'View details' }).click();
        done = win.getByRole('dialog', { name: 'Publish your website' }).getByTestId('publish-outcome');
        await done.waitFor({ timeout: 15_000 }).catch(() => undefined);
        const more = done.getByRole('button', { name: /details/i });
        if (await more.count())
          await more
            .first()
            .click()
            .catch(() => undefined);
      }
      expect(
        outcome === want,
        `the publish ended ${outcome ?? 'without an outcome'}, not ${want}: ${outcome ? (await done.first().innerText()).replace(/\s+/g, ' ').slice(0, 1500) : ''}`
      );
      const seen = await fakeHostSeen(app);
      checkPublished(fixture, seen);
      if (name === 'publish') {
        expect(seen.deploys === before.deploys + 1, `the host made ${seen.deploys - before.deploys} deployments, not one`);
        // A first publish to this host: every content is new to it, so it asked for every file it was listed.
        expect(
          seen.uploads - before.uploads > 0 && seen.uploads - before.uploads <= seen.listed,
          `the host read ${seen.uploads - before.uploads} files of the ${seen.listed} it was given`
        );
        expect(
          seen.home !== null && htmlText(seen.home).includes(fixture.heading),
          'the home page the host was given does not show the home hero’s heading'
        );
        expect(await publishStateIs(win, 'live', 30_000), 'the toolbar does not say the site is live');
      } else {
        expect(
          seen.deploys === before.deploys && seen.uploads === before.uploads,
          'the host was sent the website again, which it already serves'
        );
        expect(seen.liveAsks > before.liveAsks, 'the host was never asked what it serves');
      }
      await ctx.mark('publish.output', {
        scenario: name,
        files: seen.listed,
        bytes: seen.listedBytes,
        uploads: seen.uploads - before.uploads
      });
      await sleep(ctx.settleMs);
      await ctx.mark('scenario.end', { scenario: name });
      await ctx.waitTrace(
        (t) => !!t.first('scenario.end', forScenario(name, 'renderer')) && !!t.first('scenario.end', forScenario(name, 'main'))
      );
      if (name === 'publish') {
        await win.keyboard.press('Escape');
        await done.waitFor({ state: 'hidden', timeout: 15_000 }).catch(() => undefined);
      } else {
        await win.locator('.modal-foot').getByRole('button', { name: 'Close', exact: true }).last().click();
        await win.getByRole('dialog', { name: 'Publish your website' }).waitFor({ state: 'detached', timeout: 15_000 });
      }
    },
    measure(trace) {
      const m = new Collector();
      const begin = m.need('scenario.start (main)', trace.first('scenario.start', forScenario(name, 'main')));
      const end = m.need('scenario.end (main)', trace.first('scenario.end', forScenario(name, 'main'), begin?.t));
      // This scenario's own publish: never the one before or after it in the chain.
      const total = m.need(
        'controller.hostingPublish',
        trace.first('controller.hostingPublish', inProc('main'), begin?.t ?? Infinity, end?.t ?? -Infinity)
      );
      const from = startOf(total) ?? Infinity;
      const to = total?.t ?? -Infinity;
      const span = (n: string) => m.need(n, trace.first(n, inProc('main'), from, to));
      const stage = span('export.stage');
      const build = span('export.build');
      const list = span('hosting.list');
      const unchanged = span('hosting.unchanged');
      m.span(`${name}.total`, total);
      m.span(`${name}.stage`, stage);
      m.span(`${name}.build`, build);
      // From the build to the listing: the built website's checks.
      const listStart = startOf(list);
      if (build && listStart !== undefined) m.ms(`${name}.verify`, listStart - build.t);
      // Every file of the website listed: read, hashed and searched for the user's secrets.
      m.span(`${name}.list`, list);
      m.span(`${name}.unchanged`, unchanged);
      if (name === 'publish') m.span(`${name}.upload`, span('hosting.upload'));
      m.count(`${name}.filesListed`, Number(list?.attrs?.files ?? 0));
      m.count(`${name}.filesRead`, delta(total, 'deploy.filesRead'));
      m.count(`${name}.bytesRead`, delta(total, 'deploy.bytesRead'), 'bytes');
      m.count(`${name}.bytesHashed`, delta(total, 'deploy.bytesHashed'), 'bytes');
      m.count(`${name}.bytesSearched`, delta(total, 'deploy.bytesSearched'), 'bytes');
      m.count(`${name}.uploadReads`, delta(total, 'deploy.uploadReads'));
      m.count(`${name}.uploadBytes`, delta(total, 'deploy.uploadBytes'), 'bytes');
      // Pages of the built website opened in a browser before it goes out (#1534).
      m.count(`${name}.pagesChecked`, delta(total, 'export.pagesChecked'));
      m.span(`${name}.browserCheck`, trace.first('export.verify.browser', inProc('main'), from, to));
      const output = m.need('publish.output', trace.first('publish.output', forScenario(name, 'main'), to, end?.t));
      if (output) {
        m.count(`${name}.outputFiles`, Number(output.attrs?.files));
        m.count(`${name}.outputBytes`, Number(output.attrs?.bytes), 'bytes');
      }
      const stalls = (a: number, b: number) => Math.max(0, ...trace.all('main.stall', inProc('main'), a, b).map((r) => r.ms ?? 0));
      m.ms(`${name}.mainStallMax`, total ? stalls(from, to) : undefined);
      // The longest the main process stopped answering while the website was listed (its IPC and input wait).
      m.ms(`${name}.listStallMax`, list && listStart !== undefined ? stalls(listStart, list.t + 100) : undefined);
      return m;
    }
  };
}

export const publishSite = publishScenario('publish', 'open');
export const publishAgain = publishScenario('publishAgain', 'publish');

/**
 * The check of whether the published project's live site is up to date (#2649), as it runs while the author works on
 * a published project: each time the editor window comes to the front (and after each change the watch sees), the
 * app reads where the project publishes, what it last published there, and its hand-written files again. The window
 * is brought to the front PUBLISH_STATUS_FOCUSES times, as Electron says it (its focus event: a headless window never
 * takes focus itself), each once the last read has ended. The check: each focus read the state once, the toolbar
 * still says the site is live, and then a public file the author adds outside the app makes it say there are changes.
 */
export const publishStatus: Scenario = {
  name: 'publishStatus',
  after: 'publishAgain',
  description: `Bring the editor window to the front ${PUBLISH_STATUS_FOCUSES} times with the project published, each reading whether the live site is up to date.`,
  async run(ctx) {
    const { win, app, projectDir } = ctx;
    const name = 'publishStatus';
    expect(await publishStateIs(win, 'live', 30_000), 'the toolbar does not say the site is live before the focuses');
    await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
    await ctx.mark('scenario.start', { scenario: name });
    const reads = (t: Trace) =>
      t.all('publishing.read', inProc('main'), t.first('scenario.start', forScenario(name, 'main'))?.t ?? Infinity).length;
    // The hidden camera can also have a BrowserWindow. Only the editor listens for a publishing check.
    const signalFocus = async () => {
      const handled = await app.evaluate(({ BrowserWindow }, url) => {
        const editor = BrowserWindow.getAllWindows().find(
          (w) => !w.isDestroyed() && !w.webContents.isDestroyed() && w.webContents.getURL().split('#')[0] === url
        );
        return editor?.emit('focus');
      }, win.url().split('#')[0]);
      expect(handled, 'the editor window did not receive the focus event');
    };
    for (let i = 0; i < PUBLISH_STATUS_FOCUSES; i++) {
      await signalFocus();
      const t = await ctx.waitTrace((tr) => reads(tr) >= i + 1, 15_000);
      expect(reads(t) === i + 1, `focus ${i + 1} read the publishing state ${reads(t) - i} times, not once`);
      await sleep(PUBLISH_STATUS_GAP_MS);
    }
    await ctx.mark('scenario.end', { scenario: name });
    await ctx.waitTrace(
      (t) => !!t.first('scenario.end', forScenario(name, 'renderer')) && !!t.first('scenario.end', forScenario(name, 'main'))
    );
    expect(await publishStateIs(win, 'live', 5_000), 'the toolbar no longer says the site is live, with nothing changed');
    // A public file of the author's own, added outside the app: the website it would publish changed.
    writeFileSync(join(projectDir, 'static', 'perf-note.txt'), `Added outside the app, iteration ${ctx.iteration}.\n`);
    await signalFocus();
    expect(await publishStateIs(win, 'changes', 15_000), 'a public file added outside the app did not show as a change to publish');
  },
  measure(trace) {
    const name = 'publishStatus';
    const m = new Collector();
    const begin = m.need('scenario.start (main)', trace.first('scenario.start', forScenario(name, 'main')));
    const end = m.need('scenario.end (main)', trace.first('scenario.end', forScenario(name, 'main'), begin?.t));
    const from = begin?.t ?? Infinity;
    const to = end?.t ?? -Infinity;
    const reads = trace.all('publishing.read', inProc('main'), from, to);
    const authored = trace.all('publishing.authored', inProc('main'), from, to);
    if (reads.length !== PUBLISH_STATUS_FOCUSES) m.need(`${PUBLISH_STATUS_FOCUSES} publishing.read spans`, undefined);
    if (authored.length !== PUBLISH_STATUS_FOCUSES || authored.some((r) => r.attrs?.asked !== true))
      m.need(`${PUBLISH_STATUS_FOCUSES} publishing.authored spans that looked at the files`, undefined);
    const per = (rs: PerfRecord[], counter: string) => rs.reduce((n, r) => n + delta(r, counter), 0) / Math.max(1, rs.length);
    m.ms(`${name}.read`, reads.length ? median(reads.map((r) => r.ms ?? 0)) : undefined);
    m.ms(`${name}.authored`, authored.length ? median(authored.map((r) => r.ms ?? 0)) : undefined);
    // Per focus: what each read of the publishing state looked at.
    m.count(`${name}.filesListedPerRead`, per(reads, 'publishing.filesListed'));
    m.count(`${name}.statsPerRead`, per(reads, 'files.stats'));
    m.count(`${name}.filesHashedPerRead`, per(reads, 'publishing.filesHashed'));
    m.count(`${name}.bytesHashedPerRead`, per(reads, 'publishing.bytesHashed'), 'bytes');
    // Everything the main process did for the focuses, the generated files' own check (#2237) among it.
    if (begin && end) {
      m.count(`${name}.stats`, counter(end, 'files.stats') - counter(begin, 'files.stats'));
      m.count(`${name}.filesRead`, counter(end, 'files.read') - counter(begin, 'files.read'));
    }
    m.ms(
      `${name}.mainStallMax`,
      begin && end ? Math.max(0, ...trace.all('main.stall', inProc('main'), from, to).map((r) => r.ms ?? 0)) : undefined
    );
    return m;
  }
};

// ---------------------------------------------------------------------------
// memory
// ---------------------------------------------------------------------------

/** How many edits `memory` makes to the home hero's Heading; `edits` growth is what the 2nd to the last left behind. */
export const MEMORY_EDITS = 50;
/** The readings `memory` takes, in order, and their kinds. */
export const MEMORY_READINGS = [
  ['welcome', 'rest'],
  ['open', 'peak'],
  ['canvas', 'rest'],
  ['edit1', 'rest'],
  [`edit${MEMORY_EDITS}`, 'rest'],
  ['closed', 'rest']
] as const;
/** How long after the project has closed `closed` is read: always the same age, so a build that lets go of a process
 *  later than another shows it (Chromium ends the preview frame's renderer some 10 s after the frame goes). */
export const CLOSED_AFTER_MS = 20_000;
/** How long `memory` leaves the app after each edit is applied: past the file watcher's look at the save (400 ms
 *  after it), so the next edit never lands in the middle of it. */
export const EDIT_PACE_MS = 600;

type Snapshot = Awaited<ReturnType<BuilderApi['project']['snapshot']>>;
const snapshotOf = (win: Page): Promise<Snapshot> => win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());

export const memory: Scenario = {
  name: 'memory',
  after: 'launch',
  memory: true,
  deadlineMs: 15 * 60_000,
  description: `The memory of every process of the app at rest on a fresh Welcome, with the fixture open on the canvas, after 1 and ${MEMORY_EDITS} edits of the home hero's Heading, and back on Welcome once the project is closed; and its peak while the fixture opens.`,
  async run(ctx) {
    const { win, fixture } = ctx;
    const probe = ctx.memory;
    if (!probe) throw new Error('the memory scenario was run without a memory probe');
    await probe.rest('welcome');
    // Opened as `open` opens it, after the files have settled, to the canvas reporting the home page ready to edit;
    // not timed, and sampled throughout for its peak.
    const wait = ctx.restoredAt + FILES_SETTLE_MS - Date.now();
    if (wait > 0) await sleep(wait);
    await probe.peak('open', async () => {
      await openFromWelcome(ctx);
      const ready = (t: Trace) => {
        const asked = t.first('open.requested', inProc('renderer'));
        return asked ? t.first('canvas.ready', homeReady(fixture), asked.t) : undefined;
      };
      expect(ready(await ctx.waitTrace((t) => !!ready(t), 15_000)), 'the canvas never reported the home page ready to edit');
    });
    await checkOpened(ctx);
    await probe.rest('canvas');
    const before = await snapshotOf(win);
    expect(before, 'no project is open');
    // The hero chosen in Layers and its Heading shown in the Inspector once; each edit is one commit of that field.
    await win.getByRole('button', { name: 'Layers', exact: true }).first().click();
    await win.getByRole('treeitem', { name: HERO_NAME }).first().click();
    await showRailView(win, 'inspect');
    const field = win.getByRole('textbox', { name: 'Heading', exact: true }).first();
    await field.waitFor({ timeout: 15_000 });
    const heading = (i: number) => `Memory heading ${ctx.iteration}.${i}`;
    /** The canvas reporting the edit `n` applied: the preview can show a heading before its bridge says so. */
    const applied = async (n: number) => {
      // Applied in place, or by a full reload of the preview, whose new page reports itself ready at that revision.
      const shown = (x: Trace) =>
        x.first('canvas.revisionApplied', atRevision(before.revision + n)) ??
        x.first('canvas.ready', (r) => homeReady(fixture)(r) && r.attrs?.revision === before.revision + n);
      expect(shown(await ctx.waitTrace((x) => !!shown(x), 30_000)), `the canvas never reported edit ${n} applied`);
    };
    for (let i = 1; i <= MEMORY_EDITS; i++) {
      await field.fill(heading(i));
      await win.keyboard.press('Tab');
      await preview(win)
        .getByRole('heading', { name: heading(i), exact: true, level: 1 })
        .first()
        .waitFor({ timeout: 60_000 });
      await applied(i);
      if (i === 1) await probe.rest('edit1');
      else await sleep(EDIT_PACE_MS);
    }
    const after = await snapshotOf(win);
    expect(
      after && after.revision === before.revision + MEMORY_EDITS,
      `the edits left the project at revision ${after?.revision}, not ${before.revision + MEMORY_EDITS}`
    );
    expect(
      findHeading(after.state.pages[fixture.homePageId], fixture.heroId)?.heading === heading(MEMORY_EDITS),
      'the project does not hold the last heading on the home hero'
    );
    const doc = join(ctx.projectDir, 'siteorigin', 'pages', `${fixture.homePageId}.json`);
    const saved = existsSync(doc) ? (JSON.parse(readFileSync(doc, 'utf8')) as unknown) : null;
    expect(
      findHeading(saved, fixture.heroId)?.heading === heading(MEMORY_EDITS),
      'the home page’s document on disk does not hold the last heading on the home hero'
    );
    await probe.rest(`edit${MEMORY_EDITS}`);
    const closed = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.projects.close());
    expect(closed.ok, 'the project did not close');
    await win.locator('.welcome').waitFor({ timeout: 60_000 });
    expect((await snapshotOf(win)) === null, 'a project is still open after it was closed');
    await sleep(CLOSED_AFTER_MS);
    await probe.rest('closed');
  },
  measure(_trace, _fixture, readings = []) {
    const m = new Collector();
    const reading = (label: string, kind: 'rest' | 'peak' = 'rest') => readings.find((r) => r.label === label && r.kind === kind);
    for (const [label, kind] of MEMORY_READINGS) readingMetrics(m, label, reading(label, kind));
    growthMetrics(m, 'edits', reading('edit1'), reading(`edit${MEMORY_EDITS}`));
    growthMetrics(m, 'close', reading('welcome'), reading('closed'));
    return m;
  }
};

/** How many times `reopen` opens the fixture from Welcome and closes it again. */
export const REOPEN_CYCLES = 5;
/** The readings `reopen` takes, in order, all at rest: Welcome before the first open, the canvas of the first, and
 *  Welcome after the first close and after the last. */
export const REOPEN_READINGS = ['welcome', 'canvas', 'closed1', `closed${REOPEN_CYCLES}`] as const;

export const reopen: Scenario = {
  name: 'reopen',
  after: 'launch',
  memory: true,
  deadlineMs: 15 * 60_000,
  description: `The memory of every process of the app at rest on a fresh Welcome, with the fixture open on the canvas, and back on Welcome after the fixture has been opened from its card and closed once and ${REOPEN_CYCLES} times: what a closed project leaves behind, and whether closing more of them adds to it.`,
  async run(ctx) {
    const { win, fixture } = ctx;
    const probe = ctx.memory;
    if (!probe) throw new Error('the reopen scenario was run without a memory probe');
    await probe.rest('welcome');
    const wait = ctx.restoredAt + FILES_SETTLE_MS - Date.now();
    if (wait > 0) await sleep(wait);
    for (let cycle = 1; cycle <= REOPEN_CYCLES; cycle++) {
      // Opened as `open` opens it, to the canvas reporting this open's home page ready to edit: the cycle-th open of
      // the launch, never an earlier one's.
      await openFromWelcome(ctx);
      const ready = (t: Trace) => {
        const asked = t.all('open.requested', inProc('renderer'));
        return asked.length === cycle ? t.first('canvas.ready', homeReady(fixture), asked[cycle - 1].t) : undefined;
      };
      expect(
        ready(await ctx.waitTrace((t) => !!ready(t), 15_000)),
        `the canvas never reported the home page ready to edit in open ${cycle}`
      );
      await checkOpened(ctx);
      if (cycle === 1) await probe.rest('canvas');
      const closed = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.projects.close());
      expect(closed.ok, `the project did not close after open ${cycle}`);
      await win.locator('.welcome').waitFor({ timeout: 60_000 });
      expect((await snapshotOf(win)) === null, `a project is still open after close ${cycle}`);
      if (cycle === 1 || cycle === REOPEN_CYCLES) {
        // The same age as `memory`'s closed reading, so the preview's renderer has gone in both.
        await sleep(CLOSED_AFTER_MS);
        await probe.rest(`closed${cycle}`);
      }
    }
  },
  measure(_trace, _fixture, readings = []) {
    const m = new Collector();
    const reading = (label: string) => readings.find((r) => r.label === label && r.kind === 'rest');
    for (const label of REOPEN_READINGS) readingMetrics(m, label, reading(label));
    // What the first project closed left behind; what the next ones closed added to it; and the two together.
    growthMetrics(m, 'close', reading('welcome'), reading('closed1'));
    growthMetrics(m, 'cycles', reading('closed1'), reading(`closed${REOPEN_CYCLES}`));
    growthMetrics(m, 'reopen', reading('welcome'), reading(`closed${REOPEN_CYCLES}`));
    return m;
  }
};

// ---------------------------------------------------------------------------
// quickReopen
// ---------------------------------------------------------------------------

/** How many times `quickReopen` closes the fixture and opens it again at once from Welcome (#1808). */
export const QUICK_REOPENS = 10;
/** The readings `quickReopen` takes, in order, all at rest: the canvas of the first open, of the 5th and the last
 *  reopen (each once the canvas has been looked around), and Welcome after the last close. */
export const QUICK_REOPEN_READINGS = ['canvas', 'reopened5', `reopened${QUICK_REOPENS}`, 'closed'] as const;
/** The readings on the canvas, each of which also reads the preview's renderer itself. */
const QUICK_REOPEN_CANVASES = QUICK_REOPEN_READINGS.slice(0, 3);
/** What its growths compare. */
export const QUICK_REOPEN_GROWTHS = [
  ['quickReopens', 'canvas', `reopened${QUICK_REOPENS}`],
  ['firstReopens', 'canvas', 'reopened5'],
  ['laterReopens', 'reopened5', `reopened${QUICK_REOPENS}`]
] as const;
/** The longest a reopen may come after Welcome is back for the scenario to call it quick: well inside the seconds
 *  Chromium keeps a frame's renderer after the frame goes. */
export const QUICK_REOPEN_GAP_MS = 2000;
/** The pages other than home each open shows on the canvas before the project is closed. */
const QUICK_REOPEN_PAGES = 2;

/** The name the canvas gives its preview frame (the opening's session), or null with none. */
const canvasFrameName = (win: Page) =>
  win.evaluate(
    () =>
      (globalThis as unknown as { document: { querySelector(s: string): { getAttribute(n: string): string | null } | null } }).document
        .querySelector('.frame-box iframe')
        ?.getAttribute('name') ?? null
  );

/** The preview frame's renderer as the main process sees it: its pid, or null with no preview frame. */
async function previewPid(ctx: ScenarioContext): Promise<number | null> {
  const name = await canvasFrameName(ctx.win);
  if (!name) return null;
  return ctx.app.evaluate(({ BrowserWindow }, frameName) => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (w.isDestroyed() || w.webContents.isDestroyed()) continue;
      const frame = w.webContents.mainFrame.framesInSubtree.find((f) => f.name === frameName);
      if (frame) return frame.osProcessId;
    }
    return null;
  }, name);
}

/** What the preview frame's renderer holds, read through a CDP session on the frame (straight after a reading at rest,
 *  whose collection it follows): its documents, nodes and listeners (`Memory.getDOMCounters`, the whole process) and
 *  the frame's JavaScript heap in use. */
async function previewCounters(win: Page): Promise<{ documents: number; nodes: number; listeners: number; heap: number }> {
  const name = await canvasFrameName(win);
  const frame = name ? win.frames().find((f) => f.name() === name && f.parentFrame() === win.mainFrame()) : undefined;
  expect(frame, 'the canvas has no preview frame to read');
  const session = await win.context().newCDPSession(frame);
  try {
    const dom = (await session.send('Memory.getDOMCounters')) as { documents: number; nodes: number; jsEventListeners: number };
    const heap = (await session.send('Runtime.getHeapUsage')) as { usedSize: number };
    return { documents: dom.documents, nodes: dom.nodes, listeners: dom.jsEventListeners, heap: heap.usedSize };
  } finally {
    await session.detach().catch(() => undefined);
  }
}

export const quickReopen: Scenario = {
  name: 'quickReopen',
  after: 'launch',
  memory: true,
  deadlineMs: 15 * 60_000,
  description: `The memory of every process of the app, the preview's renderer above all, as the fixture is closed and opened again at once from Welcome ${QUICK_REOPENS} times, each open looked around on the canvas (${QUICK_REOPEN_PAGES} pages and back home, Preview and back to Edit): read on the canvas of the first open, the 5th reopen and the last, and on Welcome after the last close (#1808).`,
  async run(ctx) {
    const { win, fixture } = ctx;
    const probe = ctx.memory;
    if (!probe) throw new Error('the quickReopen scenario was run without a memory probe');
    const wait = ctx.restoredAt + FILES_SETTLE_MS - Date.now();
    if (wait > 0) await sleep(wait);
    const frame = preview(win);
    const shownPath = () =>
      frame.locator('html').evaluate(() => (globalThis as unknown as { location: { pathname: string } }).location.pathname);
    const showPage = async (id: string, route: string, what: string) => {
      await win.locator(`[data-page="${id}"]`).first().click();
      // The canvas goes to another page inside its frame, as a visitor's link does.
      for (const until = Date.now() + 30_000; (await shownPath().catch(() => '')) !== route; await sleep(50))
        expect(Date.now() < until, `the canvas never showed ${what} (${route})`);
      await shows(
        frame.locator('html[data-so-editing]'),
        `the canvas showed ${what} (${route}) without its page being editable`,
        30_000,
        'attached'
      );
    };
    /** As a person looks around an open project: other pages, home again, Preview and back to Edit. */
    const lookAround = async (open: number) => {
      const snap = await snapshotOf(win);
      expect(snap, `no project is open in open ${open}`);
      const pagesRail = win.locator('.rail button[data-rail="pages"]');
      if ((await pagesRail.getAttribute('aria-pressed')) !== 'true') await pagesRail.click();
      const others = snap.state.site.pageOrder
        .filter((id) => id !== fixture.homePageId && snap.state.pages[id])
        .slice(0, QUICK_REOPEN_PAGES);
      expect(
        others.length === QUICK_REOPEN_PAGES,
        `the ${fixture.spec.name} fixture has ${others.length} pages besides home, not ${QUICK_REOPEN_PAGES}`
      );
      for (const id of others) await showPage(id, snap.state.pages[id].route, snap.state.pages[id].title);
      await showPage(fixture.homePageId, fixture.homeRoute, 'the home page');
      await win.getByRole('radio', { name: 'Preview', exact: true }).first().click();
      await shows(
        frame.locator('html:not([data-so-editing])'),
        `the canvas never left editing for Preview in open ${open}`,
        30_000,
        'attached'
      );
      await win.getByRole('radio', { name: 'Edit', exact: true }).first().click();
      await shows(
        frame.locator('html[data-so-editing]'),
        `the canvas never came back to editing from Preview in open ${open}`,
        30_000,
        'attached'
      );
      await shows(
        frame.getByRole('heading', { name: fixture.heading, exact: true, level: 1 }),
        `the home hero's heading is not in the preview after looking around in open ${open}`,
        30_000
      );
    };
    const readCanvas = async (label: string) => {
      await probe.rest(label);
      const c = await previewCounters(win);
      await ctx.mark('quickReopen.preview', { scenario: 'quickReopen', label, ...c });
    };
    let shownAt = 0;
    for (let open = 0; open <= QUICK_REOPENS; open++) {
      // Opened as `open` opens it, to the canvas reporting this open's home page ready to edit: the (open + 1)th open
      // of the launch, never an earlier one's.
      const gap = open === 0 ? 0 : Date.now() - shownAt;
      await openFromWelcome(ctx);
      if (open > 0) expect(gap <= QUICK_REOPEN_GAP_MS, `reopen ${open} came ${gap} ms after Welcome was back, not at once`);
      const ready = (t: Trace) => {
        const asked = t.all('open.requested', inProc('renderer'));
        return asked.length === open + 1 ? t.first('canvas.ready', homeReady(fixture), asked[open].t) : undefined;
      };
      expect(
        ready(await ctx.waitTrace((t) => !!ready(t), 30_000)),
        `the canvas never reported the home page ready to edit in open ${open + 1}`
      );
      await checkOpened(ctx);
      await ctx.mark('quickReopen.opened', { scenario: 'quickReopen', open, previewPid: (await previewPid(ctx)) ?? -1 });
      await lookAround(open + 1);
      if (open === 0) await readCanvas('canvas');
      else if (open === 5 || open === QUICK_REOPENS) await readCanvas(`reopened${open}`);
      const closed = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.projects.close());
      expect(closed.ok, `the project did not close after open ${open + 1}`);
      await win.locator('.welcome').waitFor({ timeout: 60_000 });
      expect((await snapshotOf(win)) === null, `a project is still open after close ${open + 1}`);
      shownAt = Date.now();
      await ctx.mark('quickReopen.closed', { scenario: 'quickReopen', open });
    }
    // The same age as `memory`'s closed reading, so the preview's renderer has gone.
    await sleep(CLOSED_AFTER_MS);
    await probe.rest('closed');
  },
  measure(trace, fixture, readings = []) {
    const m = new Collector();
    const reading = (label: string) => readings.find((r) => r.label === label && r.kind === 'rest');
    for (const label of QUICK_REOPEN_READINGS) readingMetrics(m, label, reading(label));
    for (const [name, from, to] of QUICK_REOPEN_GROWTHS) growthMetrics(m, name, reading(from), reading(to));
    // What the preview's renderer holds at each reading on the canvas, as it says itself.
    const counters = (label: string) =>
      m.need(
        `quickReopen.preview ${label}`,
        trace.first('quickReopen.preview', (r) => forScenario('quickReopen', 'main')(r) && r.attrs?.label === label)
      );
    for (const label of QUICK_REOPEN_CANVASES) {
      const c = counters(label);
      if (!c) continue;
      for (const k of ['documents', 'nodes', 'listeners'] as const) m.count(`quickReopen.${label}.preview.${k}`, Number(c.attrs?.[k]));
      m.count(`quickReopen.${label}.preview.heap`, Number(c.attrs?.heap), 'memory');
    }
    // Each reopen: whether its preview frame landed in the renderer the open before had, how soon after Welcome it came,
    // and how long it took from the click to the home page ready to edit.
    const opens = trace.all('quickReopen.opened', forScenario('quickReopen', 'main'));
    if (opens.length !== QUICK_REOPENS + 1) {
      m.need(`quickReopen.opened (all ${QUICK_REOPENS + 1} opens)`, undefined);
      return m;
    }
    const pids = opens.map((r) => Number(r.attrs?.previewPid));
    if (pids.some((p) => !(p > 0))) m.need('quickReopen.opened (with its preview renderer)', undefined);
    m.count('quickReopen.renderersReused', pids.slice(1).filter((p, i) => p === pids[i]).length);
    m.count('quickReopen.renderers', new Set(pids).size);
    const asked = trace.all('open.requested', inProc('renderer'));
    const closes = trace.all('quickReopen.closed', forScenario('quickReopen', 'renderer'));
    const gaps: number[] = [];
    const times: number[] = [];
    for (let i = 1; i <= QUICK_REOPENS; i++) {
      // From Welcome back after the close before (the editor's mark) to the card's click, and from the click to the
      // home page ready to edit.
      const closed = closes.find((r) => r.attrs?.open === i - 1);
      if (closed && asked[i]) gaps.push(asked[i].t - closed.t);
      else m.need(`quickReopen.closed and open.requested (reopen ${i})`, undefined);
      // This open's, never the next one's.
      const ready = asked[i] && trace.first('canvas.ready', homeReady(fixture), asked[i].t, asked[i + 1]?.t);
      if (ready) times.push(ready.t - asked[i].t);
      else m.need(`canvas.ready (reopen ${i})`, undefined);
    }
    if (gaps.length === QUICK_REOPENS) m.ms('quickReopen.gapMs', median(gaps));
    if (times.length === QUICK_REOPENS) m.ms('quickReopen.reopenCanvasReady', median(times));
    return m;
  }
};

// ---------------------------------------------------------------------------
// welcomeReopens
// ---------------------------------------------------------------------------

/** How many times `welcomeReopens` opens a project from its card on Welcome and closes it again (#1941): past the 31st,
 *  where the editor's renderer was once seen to step up. */
export const WELCOME_REOPENS = 32;
/** The closes after which `welcomeReopens` reads the app at rest on Welcome: the first, either side of the 31st, and the last. */
export const WELCOME_REOPEN_CLOSES = [1, 30, 31, 32] as const;
/** The readings `welcomeReopens` takes, in order, all at rest: Welcome before the first open, the canvas of each copy's
 *  first open (the project still open), and Welcome after each of the closes above. */
export const WELCOME_REOPEN_READINGS: readonly string[] = [
  'welcome',
  'canvas1',
  'canvas2',
  ...WELCOME_REOPEN_CLOSES.map((n) => `closed${n}`)
];
/** What its growths compare. */
export const WELCOME_REOPEN_GROWTHS = [
  ['firstClose', 'welcome', 'closed1'],
  ['step31', 'closed30', 'closed31'],
  ['laterCloses', 'closed1', 'closed32'],
  ['overWelcome', 'welcome', 'closed32']
] as const;
/** How long after a close `welcomeReopens` reads the editor renderer's resident set, as #1941 read it: before the
 *  reading at rest, which collects garbage first. */
export const WELCOME_RSS_AFTER_MS = 16_000;

/** The editor window's renderer, as the main process gives it: its pid and its resident set (Electron's working set, in
 *  bytes), or null with no editor window. */
async function editorRenderer(ctx: ScenarioContext): Promise<{ pid: number; workingSet: number } | null> {
  const editorUrl = ctx.win.url().split('#')[0];
  return ctx.app.evaluate(({ app, BrowserWindow }, url) => {
    const win = BrowserWindow.getAllWindows().find(
      (w) => !w.isDestroyed() && !w.webContents.isDestroyed() && w.webContents.getURL().split('#')[0] === url
    );
    if (!win) return null;
    const pid = win.webContents.getOSProcessId();
    const metric = app.getAppMetrics().find((m) => m.pid === pid);
    return metric ? { pid, workingSet: metric.memory.workingSetSize * 1024 } : null;
  }, editorUrl);
}

export const welcomeReopens: Scenario = {
  name: 'welcomeReopens',
  after: 'launch',
  memory: true,
  deadlineMs: 25 * 60_000,
  description: `The memory of every process of the app, the editor's renderer above all, as the fixture and a copy of it are opened in turn from their cards on Welcome and closed again ${WELCOME_REOPENS} times, Welcome left ${CLOSED_AFTER_MS / 1000} s after each close: read on a fresh Welcome, on the canvas of each copy's first open, and on Welcome after closes ${WELCOME_REOPEN_CLOSES.join(', ')}, with the editor's resident set ${WELCOME_RSS_AFTER_MS / 1000} s after each of those closes (#1941).`,
  async run(ctx) {
    const { win, fixture } = ctx;
    const probe = ctx.memory;
    if (!probe) throw new Error('the welcomeReopens scenario was run without a memory probe');
    const other = ctx.otherProjectDir;
    expect(other, 'no second copy of the fixture was prepared to open in turn');
    const dirs = [ctx.projectDir, other];
    // One renderer throughout: what it holds after the closes is what the earlier opens left in it.
    const first = await editorRenderer(ctx);
    expect(first, 'the editor window has no renderer to read');
    const sameEditor = async (when: string) => {
      const now = await editorRenderer(ctx);
      expect(
        now && now.pid === first.pid,
        `the editor's renderer is not the one it was at launch ${when} (${first.pid}, now ${now?.pid ?? 'none'})`
      );
      return now;
    };
    await probe.rest('welcome');
    const wait = ctx.restoredAt + FILES_SETTLE_MS - Date.now();
    if (wait > 0) await sleep(wait);
    for (let cycle = 1; cycle <= WELCOME_REOPENS; cycle++) {
      // Opened as `open` opens it, to the canvas reporting this open's home page ready to edit: the cycle-th open of
      // the launch, never an earlier one's.
      const dir = dirs[(cycle - 1) % 2];
      await openFromWelcome(ctx, 0, dir);
      const ready = (t: Trace) => {
        const asked = t.all('open.requested', inProc('renderer'));
        return asked.length === cycle ? t.first('canvas.ready', homeReady(fixture), asked[cycle - 1].t) : undefined;
      };
      expect(
        ready(await ctx.waitTrace((t) => !!ready(t), 15_000)),
        `the canvas never reported the home page ready to edit in open ${cycle}`
      );
      await checkOpened(ctx, dir);
      if (cycle <= 2) await probe.rest(`canvas${cycle}`);
      const closed = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.projects.close());
      expect(closed.ok, `the project did not close after open ${cycle}`);
      await win.locator('.welcome').waitFor({ timeout: 60_000 });
      const closedAt = Date.now();
      expect((await snapshotOf(win)) === null, `a project is still open after close ${cycle}`);
      const read = (WELCOME_REOPEN_CLOSES as readonly number[]).includes(cycle);
      if (read) {
        await sleep(Math.max(0, closedAt + WELCOME_RSS_AFTER_MS - Date.now()));
        const editor = await sameEditor(`after close ${cycle}`);
        // A figure the system could not give (Electron reports 0 then) is no reading: never a resident set of nothing.
        expect(
          Number.isFinite(editor.workingSet) && editor.workingSet > 0,
          `the editor's resident set could not be read after close ${cycle}`
        );
        await ctx.mark('welcomeReopens.editorWorkingSet', { scenario: 'welcomeReopens', close: cycle, bytes: editor.workingSet });
      }
      // Welcome is left at least as long after every close, read or not: never a run of reopens made at once (that is
      // quickReopen's).
      await sleep(Math.max(0, closedAt + CLOSED_AFTER_MS - Date.now()));
      if (read) await probe.rest(`closed${cycle}`);
    }
    await sameEditor('after the last close');
  },
  measure(trace, _fixture, readings = []) {
    const m = new Collector();
    const reading = (label: string) => readings.find((r) => r.label === label && r.kind === 'rest');
    for (const label of WELCOME_REOPEN_READINGS) readingMetrics(m, label, reading(label));
    for (const [name, from, to] of WELCOME_REOPEN_GROWTHS) growthMetrics(m, name, reading(from), reading(to));
    // The editor's resident set 16 s after the closes read, before any collection of the reading's: the figure #1941 saw.
    // A mark without a figure is missing, never a zero.
    const resident = new Map<number, number>();
    for (const close of WELCOME_REOPEN_CLOSES) {
      const what = `welcomeReopens.editorWorkingSet (close ${close})`;
      const mark = trace.first(
        'welcomeReopens.editorWorkingSet',
        (r) => forScenario('welcomeReopens', 'main')(r) && r.attrs?.close === close
      );
      const bytes =
        typeof mark?.attrs?.bytes === 'number' && Number.isFinite(mark.attrs.bytes) && mark.attrs.bytes > 0 ? mark.attrs.bytes : undefined;
      if (bytes === undefined) {
        m.need(what, undefined);
        continue;
      }
      resident.set(close, bytes);
      m.count(`welcomeReopens.closed${close}.editorWorkingSet`, bytes, 'memory');
    }
    // Signed, as a growth is (results.ts isGrowthMetric): never read as a percentage of itself.
    const [before, after] = [resident.get(30), resident.get(31)];
    if (before !== undefined && after !== undefined) m.count('welcomeReopens.step31.growth.editorWorkingSet', after - before, 'memory');
    return m;
  }
};

// ---------------------------------------------------------------------------
// exportMemory
// ---------------------------------------------------------------------------

/** The readings `exportMemory` takes, in order, and their kinds. */
export const EXPORT_MEMORY_READINGS = [
  ['canvas', 'rest'],
  ['export', 'peak'],
  ['exported', 'rest']
] as const;
/** How long after the export finished `exported` is read: always the same age, as `closed` is after a close, so a build
 *  that lets go of what the export held later than another shows it. */
export const EXPORTED_AFTER_MS = CLOSED_AFTER_MS;
/** The heading `exportMemory` gives the home hero: before the export (`0`), and straight after it (`1`). */
export const exportMemoryHeading = (iteration: number, k: number) => `Export memory heading ${iteration}.${k}`;

/** The canvas first reporting the project at `revision` applied, from `from`: in place, or by a full reload whose page
 *  says it is ready at that revision. */
const appliedAt =
  (fixture: FixtureFacts, revision: number, from?: number) =>
  (t: Trace): PerfRecord | undefined => {
    const inPlace = t.first('canvas.revisionApplied', (r) => r.proc === 'renderer' && atRevision(revision)(r), from);
    const reloaded = t.first('canvas.ready', (r) => homeReady(fixture)(r) && r.attrs?.revision === revision, from);
    return inPlace && reloaded ? (inPlace.t <= reloaded.t ? inPlace : reloaded) : (inPlace ?? reloaded);
  };

export const exportMemory: Scenario = {
  name: 'exportMemory',
  after: 'open',
  memory: true,
  deadlineMs: 15 * 60_000,
  description:
    'The memory of every process of the app at rest on the canvas, at its peak while the website is exported as a folder from the Export dialog, and at rest again 20 s after the export finished, with an edit shown in the preview straight after it.',
  async run(ctx) {
    const { win, fixture } = ctx;
    const probe = ctx.memory;
    if (!probe) throw new Error('exportMemory was run without a memory probe');
    // The hero chosen in Layers and its Heading changed once in the Inspector, untimed, so the reading before the export
    // holds what a first edit loads, as the one after it does.
    const hero = win.getByRole('treeitem', { name: HERO_NAME }).first();
    if (!(await hero.isVisible())) await win.getByRole('button', { name: 'Layers', exact: true }).first().click();
    await hero.click();
    await showRailView(win, 'inspect');
    const field = win.getByRole('textbox', { name: 'Heading', exact: true }).first();
    await field.waitFor({ timeout: 15_000 });
    /** The Heading changed to `text`, shown in the preview, and the canvas reporting the project at `revision` applied. */
    const change = async (text: string, revision: number) => {
      await field.fill(text);
      await win.keyboard.press('Tab');
      const shown = await preview(win)
        .getByRole('heading', { name: text, exact: true, level: 1 })
        .first()
        .waitFor({ timeout: 60_000 })
        .then(
          () => true,
          () => false
        );
      expect(shown, `the preview never showed the heading “${text}”`);
      expect(
        appliedAt(fixture, revision)(await ctx.waitTrace((t) => !!appliedAt(fixture, revision)(t), 30_000)),
        `the canvas never reported revision ${revision} applied`
      );
    };
    const start = await snapshotOf(win);
    expect(start, 'no project is open');
    await change(exportMemoryHeading(ctx.iteration, 0), start.revision + 1);
    await probe.rest('canvas');
    const parent = exportsFolder(ctx);
    rmSync(parent, { recursive: true, force: true });
    mkdirSync(parent, { recursive: true });
    const { modal, card, before, earlier } = await websiteExportReady(ctx, parent);
    expect(
      before.revision === start.revision + 1,
      `the edit before the export left the project at revision ${before.revision}, not ${start.revision + 1}`
    );
    // Opening the dialog may set off a workspace save: it lands before the export starts, not in it.
    await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
    await ctx.mark('scenario.start', { scenario: 'exportMemory' });
    let result: Locator | undefined;
    await probe.peak('export', async () => {
      await card.click();
      result = await websiteExportResult(modal);
    });
    const finished = Date.now();
    await checkWebsiteExport(ctx, result!, before, earlier, parent, exportMemoryHeading(ctx.iteration, 0));
    await closeExportDialog(modal);
    // The preview usable at once: the Heading changed again straight after, shown in the preview and applied by the
    // canvas. Recording the addresses the export published may have moved the project on.
    const exported = await snapshotOf(win);
    expect(exported, 'no project is open after the export');
    await ctx.mark('exportMemory.edit', { scenario: 'exportMemory', revision: exported.revision });
    await change(exportMemoryHeading(ctx.iteration, 1), exported.revision + 1);
    const after = await snapshotOf(win);
    expect(
      after && after.revision === exported.revision + 1,
      `the edit after the export left the project at revision ${after?.revision}, not ${exported.revision + 1}`
    );
    expect(
      findHeading(after.state.pages[fixture.homePageId], fixture.heroId)?.heading === exportMemoryHeading(ctx.iteration, 1),
      'the project does not hold the heading changed after the export'
    );
    const wait = finished + EXPORTED_AFTER_MS - Date.now();
    if (wait > 0) await sleep(wait);
    await probe.rest('exported');
    await ctx.mark('scenario.end', { scenario: 'exportMemory' });
    await ctx.waitTrace(
      (t) =>
        !!t.first('scenario.end', forScenario('exportMemory', 'renderer')) && !!t.first('scenario.end', forScenario('exportMemory', 'main'))
    );
  },
  measure(trace, fixture, readings = []) {
    const m = new Collector();
    const reading = (label: string, kind: 'rest' | 'peak' = 'rest') => readings.find((r) => r.label === label && r.kind === kind);
    for (const [label, kind] of EXPORT_MEMORY_READINGS) readingMetrics(m, label, reading(label, kind));
    growthMetrics(m, 'export', reading('canvas'), reading('exported'));
    const begin = m.need('scenario.start (main)', trace.first('scenario.start', forScenario('exportMemory', 'main')));
    const end = m.need('scenario.end (main)', trace.first('scenario.end', forScenario('exportMemory', 'main'), begin?.t));
    // This scenario's own export, and its production build.
    const total = m.need(
      'controller.exportStatic',
      trace.first('controller.exportStatic', inProc('main'), begin?.t ?? Infinity, end?.t ?? -Infinity)
    );
    m.span('exportMemory.total', total);
    m.span(
      'exportMemory.build',
      m.need('export.build', trace.first('export.build', inProc('main'), startOf(total) ?? Infinity, total?.t ?? -Infinity))
    );
    // The edit straight after the export, from the editor sending it to the canvas reporting it applied.
    const asked = m.need(
      'exportMemory.edit (renderer)',
      trace.first('exportMemory.edit', forScenario('exportMemory', 'renderer'), total?.t ?? Infinity)
    );
    const req = m.need('edit.requested (after the export)', trace.first('edit.requested', inProc('renderer'), asked?.t ?? Infinity));
    const target = typeof asked?.attrs?.revision === 'number' ? asked.attrs.revision + 1 : NaN;
    const shown = m.need('canvas.revisionApplied (after the export)', asked ? appliedAt(fixture, target, asked.t)(trace) : undefined);
    m.since('exportMemory.editAfter', req, shown);
    return m;
  }
};

// ---------------------------------------------------------------------------
// noWindow
// ---------------------------------------------------------------------------

/** The readings `noWindow` takes, in order: a fresh Welcome, the fixture open on the canvas with the hero selected, the
 *  app with the project still open and its window closed, and the canvas again in the window brought up after it. */
export const NO_WINDOW_READINGS = ['welcome', 'canvas', 'noWindow', 'reopened'] as const;
/** How long after the window closed `noWindow` is read: as `closed` is after a close, so a build that lets go of a
 *  process later than another shows it (Chromium keeps the preview frame's renderer some 10 s). */
export const NO_WINDOW_AFTER_MS = CLOSED_AFTER_MS;
/** The heading `noWindow` writes into the home page's file outside the app while it has no window. */
export const NO_WINDOW_OUTSIDE_HEADING = 'Benchmark heading changed with no window';
/** How long the app has to take that change once a window is back, before the file is saved again. */
const NO_WINDOW_OUTSIDE_WAIT_MS = 15_000;

/** The editor's window, by its address, closed as Close Window or its close button closes it (through the editor's
 *  leave check, which saves what is being typed), and gone. */
async function closeEditorWindow(ctx: ScenarioContext): Promise<void> {
  const page = ctx.win;
  const gone = page.waitForEvent('close', { timeout: 60_000 });
  await ctx.app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().startsWith('app://editor/')) w.close();
  });
  await gone;
  const deadline = Date.now() + 15_000;
  let left = -1;
  while (Date.now() < deadline && (left = await ctx.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)) > 0)
    await sleep(100);
  expect(left === 0, `${left} windows are still open after the editor's was closed`);
}

/** Bring a window up again as clicking the app in the Dock does (macOS activates it), and follow it from here on. */
async function reopenEditorWindow(ctx: ScenarioContext): Promise<void> {
  const next = editorWindow(ctx.app, 60_000);
  await ctx.app.evaluate(({ app }) => void app.emit('activate'));
  const win = await next;
  // The size the runner gives the first window (tests/driver/session.ts), so the canvas is laid out the same.
  await win.setViewportSize({ width: 1440, height: 900 });
  ctx.win = win;
}

/** The project still open in the main process with no window: its lock in place and this app's. */
async function lockHeldBy(ctx: ScenarioContext, pid: number): Promise<void> {
  const file = lockFile(ctx.projectDir);
  const lock = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { pid?: unknown }) : null;
  expect(
    lock?.pid === pid,
    lock
      ? `the project's lock names another process (${String(lock.pid)}) with no window open`
      : 'the project is not locked with no window open'
  );
}

/** Where the editor is: the selection as the canvas holds it (its page and element), and the name the Inspector gives it. */
async function placeOf(win: Page): Promise<{ selected: string | null; named: string | null }> {
  const selected = await win.locator('main.canvas').first().getAttribute('data-selected-ref');
  // Only an Inspector on screen names anything: a panel kept mounted while hidden is not showing it.
  const name = inspectorName(win).first();
  const named = (await name.isVisible().catch(() => false)) ? (await name.textContent().catch(() => null))?.trim() || null : null;
  return { selected, named };
}

/** The page `noWindow` leaves the editor on: the first by address other than home (the Business starter's About). */
function otherPage(snap: NonNullable<Snapshot>, fixture: FixtureFacts): { id: string; route: string } {
  const page = Object.values(snap.state.pages)
    .filter((p) => p.id !== fixture.homePageId)
    .sort((a, b) => a.route.localeCompare(b.route))[0];
  expect(page, 'the fixture has no page but its home page');
  return { id: page.id, route: page.route };
}

/** The canvas reporting the page at `route` ready to edit at `revision` (any revision when it is undefined). */
const pageReady =
  (route: string, revision?: unknown) =>
  (r: PerfRecord): boolean =>
    r.proc === 'renderer' &&
    r.attrs?.mode === 'edit' &&
    r.attrs?.studio === false &&
    r.attrs?.path === route &&
    (revision === undefined || r.attrs?.revision === revision);

export const noWindow: Scenario = {
  name: 'noWindow',
  after: 'launch',
  memory: true,
  deadlineMs: 10 * 60_000,
  description: `The memory of every process of the app on a fresh Welcome, with the fixture open on the canvas, ${NO_WINDOW_AFTER_MS / 1000} s after its window closed with the project left open (macOS), and on the canvas again in the window brought up after it; the time from bringing it up to the canvas ready; and a change made outside the app with no window, taken when it comes back.`,
  async run(ctx) {
    const { fixture } = ctx;
    const probe = ctx.memory;
    if (!probe) throw new Error('the noWindow scenario was run without a memory probe');
    if (process.platform !== 'darwin')
      throw new Error('the noWindow scenario needs macOS: elsewhere the last window closing quits the app');
    await probe.rest('welcome');
    // Opened as `open` opens it, after the files have settled, to the canvas reporting the home page ready to edit.
    const wait = ctx.restoredAt + FILES_SETTLE_MS - Date.now();
    if (wait > 0) await sleep(wait);
    await openFromWelcome(ctx);
    const opened = (t: Trace) => {
      const asked = t.first('open.requested', inProc('renderer'));
      return asked ? t.first('canvas.ready', homeReady(fixture), asked.t) : undefined;
    };
    expect(opened(await ctx.waitTrace((t) => !!opened(t), 15_000)), 'the canvas never reported the home page ready to edit');
    await checkOpened(ctx);
    // The place a window brought up again must return to: a page other than home, chosen in Pages, its first section
    // chosen in Layers, and the Inspector showing it. The workspace save the choices set off lands before the reading.
    const shownFirst = (await snapshotOf(ctx.win))!;
    const page = otherPage(shownFirst, fixture);
    const pageHeading = findHeading(shownFirst.state.pages[page.id]);
    expect(pageHeading, `${page.route} has no heading to show`);
    await showSidebar(ctx.win, 'Pages');
    const pageRow = ctx.win.locator(`.side-panel-view:not([hidden]) [data-page="${page.id}"]`).first();
    await pageRow.click();
    // Opened in the canvas's frame (a single click opens it once it is not a double click): its row is the open one,
    // its first heading is on the page, and the frame is ready to edit.
    await pageRow.and(ctx.win.locator('[aria-selected="true"]')).waitFor({ timeout: 15_000 });
    await preview(ctx.win).getByText(pageHeading.heading, { exact: true }).first().waitFor({ timeout: 60_000 });
    await ctx.win.locator('main.canvas[data-frame="ready"]').first().waitFor({ timeout: 30_000 });
    await showSidebar(ctx.win, 'Layers');
    // The page's own first section, not the shared header Layers lists above it.
    const section = (shownFirst.state.pages[page.id] as { rootIds?: string[] }).rootIds?.[0];
    expect(section, `${page.route} has no section to select`);
    const row = ctx.win.locator(`.layers-tree [role="treeitem"][data-node="${section}"]`).first();
    await row.waitFor({ timeout: 30_000 });
    await row.locator('.layer-name').first().click();
    await row.and(ctx.win.locator('[aria-selected="true"]')).waitFor({ timeout: 15_000 });
    await showRailView(ctx.win, 'inspect');
    await inspectorName(ctx.win).first().waitFor({ timeout: 15_000 });
    const place = await placeOf(ctx.win);
    expect(place.selected && place.named, `nothing is selected on ${page.route}, or the Inspector does not name it`);
    expect(place.selected.includes(page.id), `the selection is not on ${page.route}: ${place.selected}`);
    await sleep(WORKSPACE_SAVE_WAIT_MS);
    await probe.rest('canvas');
    const before = await snapshotOf(ctx.win);
    expect(before, 'no project is open');
    const pid = await ctx.app.evaluate(() => process.pid);
    await lockHeldBy(ctx, pid);
    // Closed, and left: the project stays open with no window.
    await ctx.mark('noWindow.close', { scenario: 'noWindow' });
    await closeEditorWindow(ctx);
    await sleep(NO_WINDOW_AFTER_MS);
    await lockHeldBy(ctx, pid);
    await probe.rest('noWindow', { window: false });
    await lockHeldBy(ctx, pid);
    // Brought up again, timed to the canvas reporting the page it was left on ready in the new window.
    await ctx.mark('noWindow.reopen', { scenario: 'noWindow', revision: before.revision, route: page.route });
    await reopenEditorWindow(ctx);
    const reopened = (t: Trace) => {
      const asked = t.first('noWindow.reopen', forScenario('noWindow', 'main'));
      return asked ? t.first('canvas.ready', pageReady(page.route, before.revision), asked.t) : undefined;
    };
    expect(
      reopened(await ctx.waitTrace((t) => !!reopened(t), 60_000)),
      `the canvas in the window brought up again never reported ${page.route} ready to edit`
    );
    const back = await snapshotOf(ctx.win);
    expect(
      back && back.dir === before.dir && back.revision === before.revision,
      `the window brought up again shows ${back ? `${back.dir} at revision ${back.revision}` : 'no project'}, not the project at revision ${before.revision}`
    );
    expect(back.workspaceKey === before.workspaceKey, 'the window brought up again shows another opening of the project');
    // At Fit in this 1440px window the Inspector waits for a pick (#3765). Check that the right view
    // and selection were restored before using the rail to show the panel, without picking anything.
    expect(back.localState.rightTab === 'inspect', 'the workspace did not keep the Inspector as its right panel');
    if (ctx.win.viewportSize()?.width === 1440) {
      await ctx.win.waitForFunction(
        `document.querySelector('main.canvas')?.getAttribute('data-selected-ref') === ${JSON.stringify(place.selected)}`,
        null,
        { timeout: 30_000 }
      );
      await showRailView(ctx.win, 'inspect');
    }
    // The same selection, on the same page, and the Inspector naming it.
    let now = await placeOf(ctx.win);
    for (const until = Date.now() + 30_000; Date.now() < until && (now.selected !== place.selected || now.named !== place.named);) {
      await sleep(250);
      now = await placeOf(ctx.win);
    }
    expect(now.selected === place.selected, `the window brought up again has ${now.selected ?? 'nothing'} selected, not ${place.selected}`);
    expect(now.named === place.named, `the Inspector in the window brought up again names ${now.named ?? 'nothing'}, not ${place.named}`);
    await ctx.mark('noWindow.shown', { scenario: 'noWindow' });
    await probe.rest('reopened');
    // A change made outside the app while it has no window is taken: written beside the page's file and renamed over
    // it, as an editor saves (see `edits`), with the window still closed. A busy machine's file watch can lose the
    // system's word of it (scripts/perf/README.md): then it is saved again, still with no window, as a person would;
    // never when the app's watch went off for it and it was not taken, which is the app's failure. Then the window is
    // brought back, which must show it, taken already or found on its return.
    await closeEditorWindow(ctx);
    const doc = join(ctx.projectDir, 'siteorigin', 'pages', `${page.id}.json`);
    const text = readFileSync(doc, 'utf8');
    const target = findHeading(JSON.parse(text) as unknown);
    expect(target, `${page.route} has no heading to change`);
    const parts = text.split(JSON.stringify(target.heading));
    expect(parts.length === 2, `${page.route}’s document holds its first heading other than once`);
    const outside = `${NO_WINDOW_OUTSIDE_HEADING} ${ctx.iteration}`;
    const changed = before.revision + 1;
    let saves = 0;
    const save = async () => {
      saves++;
      await ctx.mark('noWindow.outsideSave', { scenario: 'noWindow', save: saves });
      const saving = `${doc}.${ctx.iteration}-${saves}.saving`;
      writeFileSync(saving, parts.join(JSON.stringify(outside)));
      renameSync(saving, doc);
    };
    // The project at the change's revision, as the main process puts it together for an editor (it does with none).
    const takenIn = (t: Trace) => {
      const first = t.first('noWindow.outsideSave', forScenario('noWindow', 'main'));
      return first ? t.first('controller.snapshot', (r) => r.proc === 'main' && r.attrs?.revision === changed, first.t) : undefined;
    };
    for (;;) {
      await save();
      const mark = (
        await ctx.waitTrace((t) => !!t.first('noWindow.outsideSave', (r) => r.proc === 'main' && r.attrs?.save === saves), 10_000)
      ).first('noWindow.outsideSave', (r) => r.proc === 'main' && r.attrs?.save === saves);
      const t = await ctx.waitTrace((x) => !!takenIn(x), NO_WINDOW_OUTSIDE_WAIT_MS);
      if (takenIn(t)) break;
      expect(
        !(mark && t.first('controller.watchFired', inProc('main'), mark.t)),
        'the file watch went off for the change made outside the app with no window, but the change was not taken'
      );
      if (saves >= OUTSIDE_SAVES) break;
    }
    const takenWithoutWindow = !!takenIn(await ctx.waitTrace(() => true, 0));
    await lockHeldBy(ctx, pid);
    await reopenEditorWindow(ctx);
    const holds = async () => findHeading((await snapshotOf(ctx.win))?.state.pages[page.id], target.id)?.heading === outside;
    for (const until = Date.now() + NO_WINDOW_OUTSIDE_WAIT_MS; Date.now() < until && !(await holds());) await sleep(250);
    expect(await holds(), `the change made outside the app with no window was not taken, saved ${saves} times`);
    // How many saves it took (one, unless the system lost word of it), and whether it was taken with no window.
    await ctx.mark('noWindow.outsideTaken', { scenario: 'noWindow', saves, withoutWindow: takenWithoutWindow });
    await preview(ctx.win).getByText(outside, { exact: true }).first().waitFor({ timeout: 60_000 });
    const after = await snapshotOf(ctx.win);
    expect(
      after && after.revision === before.revision + 1,
      `the change made outside the app left the project at revision ${after?.revision}, not ${before.revision + 1}`
    );
    expect(
      after.history.undoLabel === 'External change',
      `the change made outside the app is not the step Undo takes back (${after.history.undoLabel ?? 'nothing to undo'})`
    );
  },
  measure(trace, _fixture, readings = []) {
    const m = new Collector();
    const reading = (label: string) => readings.find((r) => r.label === label && r.kind === 'rest');
    for (const label of NO_WINDOW_READINGS) readingMetrics(m, label, reading(label));
    // What the project open costs over Welcome, what closing its window let go of, and what bringing it back took up.
    growthMetrics(m, 'project', reading('welcome'), reading('canvas'));
    growthMetrics(m, 'windowClosed', reading('canvas'), reading('noWindow'));
    growthMetrics(m, 'restWithoutWindow', reading('welcome'), reading('noWindow'));
    growthMetrics(m, 'windowBack', reading('canvas'), reading('reopened'));
    // Bringing the window back: from asking for it (the Dock's activate) to the new window, its editor's first commit
    // of the project, and the canvas reporting the home page ready to edit; with the preview's start when it needed one.
    const asked = m.need('noWindow.reopen', trace.first('noWindow.reopen', forScenario('noWindow', 'main')));
    const shown = m.need('noWindow.shown', trace.first('noWindow.shown', forScenario('noWindow', 'main')));
    if (!asked) return m;
    const revision = asked.attrs?.revision;
    const route = asked.attrs?.route;
    if (typeof route !== 'string') m.need('noWindow.reopen (with the page it was left on)', undefined);
    const to = shown?.t ?? Infinity;
    const ready = m.need(
      'canvas.ready (window brought up again)',
      typeof route === 'string' ? trace.first('canvas.ready', pageReady(route, revision), asked.t, to) : undefined
    );
    m.since(
      'noWindow.reopen.windowCreated',
      asked,
      m.need('launch.windowCreated (window brought up again)', trace.first('launch.windowCreated', inProc('main'), asked.t, to))
    );
    m.since(
      'noWindow.reopen.editorShown',
      asked,
      m.need(
        'renderer.commit (editor, window brought up again)',
        trace.first('renderer.commit', (r) => r.attrs?.screen === 'editor', asked.t, to)
      )
    );
    m.since('noWindow.reopen.canvasReady', asked, ready);
    const forked = trace.first('runtime.forked', inProc('main'), asked.t, ready?.t);
    m.count('noWindow.reopen.previewStarts', trace.all('runtime.forked', inProc('main'), asked.t, ready?.t).length);
    if (forked) m.since('noWindow.reopen.runtimeReady', asked, trace.all('runtime.ready', inProc('main'), asked.t, ready?.t).at(-1));
    // The saves the change made outside the app with no window took to be taken (1 unless the first was missed).
    const taken = m.need('noWindow.outsideTaken', trace.first('noWindow.outsideTaken', forScenario('noWindow', 'main'), asked.t));
    if (taken) {
      m.count('noWindow.outside.saves', Number(taken.attrs?.saves));
      m.count('noWindow.outside.takenWithoutWindow', taken.attrs?.withoutWindow === true ? 1 : 0);
    }
    return m;
  }
};

// ---------------------------------------------------------------------------
// memoryPanels
// ---------------------------------------------------------------------------

/** How many edits `memoryPanels` makes to the home hero's Heading, the sidebar's view and the dock's changed before each. */
export const PANEL_EDITS = 30;
/** The sidebar's views `memoryPanels` shows once before the edits. Three cover the canvas with a workspace of their own
 *  (the post writer, Site settings and the SEO view): each is put away again by its own button, and stays hidden from then on, since a
 *  change of what covers the canvas draws every hidden panel afresh. */
export const PANEL_SIDE_VIEWS = ['pages', 'posts', 'layers', 'insert', 'components', 'assets', 'site', 'seo'] as const;
const COVERING_VIEWS: Partial<Record<(typeof PANEL_SIDE_VIEWS)[number], string>> = {
  posts: '.post-writer-holder',
  site: '.site-settings-holder',
  seo: '.seo-view-holder'
};
/** The sidebar's views shown in turn, one before each edit, the rest hidden at the revision each was last shown at. */
export const PANEL_SIDE_TURNS = PANEL_SIDE_VIEWS.filter((v) => !COVERING_VIEWS[v]);
/** The dock's views `memoryPanels` shows in turn, one before each edit, which is made in the Inspector. */
export const PANEL_DOCK_VIEWS = ['chat', 'styles'] as const;
const DOCK_TAB_NAMES = { chat: 'AI', inspect: 'Inspector', styles: 'Site styles' } as const;
/** The readings `memoryPanels` takes at rest: before the first edit and after the last. */
export const PANEL_READINGS = ['edit0', `edit${PANEL_EDITS}`] as const;

/** One of the sidebar's views shown (its rail button pressed, unless the sidebar shows it already). */
async function showSideView(win: Page, id: (typeof PANEL_SIDE_VIEWS)[number]): Promise<void> {
  const button = win.locator(`.rail [data-rail="${id}"]`);
  if ((await button.getAttribute('aria-controls')) !== 'editor-sidebar') await button.click();
  await win.locator('#editor-sidebar').waitFor({ state: 'visible', timeout: 15_000 });
  expect((await button.getAttribute('aria-pressed')) === 'true', `the sidebar does not show its ${id} view`);
  const covering = COVERING_VIEWS[id];
  if (covering) await win.locator(covering).waitFor({ state: 'visible', timeout: 15_000 });
}

/** The AI column shown (#2895), by the right rail's AI button, unless it already shows. */
async function showAi(win: Page): Promise<void> {
  const toggle = win.locator('.rail-right [data-rail="ai"]');
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
  await win.locator('#editor-ai').waitFor({ state: 'visible', timeout: 15_000 });
}

/** One of the dock's views shown, by its tab; the AI, which has a column of its own, by its toggle. */
async function showDockView(win: Page, id: keyof typeof DOCK_TAB_NAMES): Promise<void> {
  if (id === 'chat') return showAi(win);
  await showRailView(win, id);
  await win.locator(`#dock-panel-${id}`).waitFor({ state: 'visible', timeout: 15_000 });
}

/**
 * A right panel view shown from the right rail (#2965). Its button is pressed only while the view is hidden: pressing a
 * shown view's button hides it.
 */
async function showRailView(win: Page, id: string): Promise<void> {
  const button = win.locator(`.rail-right [data-rail="${id}"]`).first();
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
}

/** The editor marking how many of the project snapshots it was handed it still holds (`editor.held`), and its arrival. */
type HeldHooks = { __siteoriginPerf?: { trackHeld?(): void; handed?(): number; held?(a: PerfAttrs): void } };
/**
 * The editor marking how many of the project snapshots it was handed it still holds (`editor.held`), counted straight
 * after the garbage is collected once more, so nothing let go of since the reading's own collection is counted. A
 * snapshot that arrived meanwhile (`handed` moved) makes it count again, up to three times; the last count stands.
 */
async function markHeld(ctx: ScenarioContext, label: string): Promise<void> {
  const { win } = ctx;
  const cdp = await win.context().newCDPSession(win);
  try {
    for (let attempt = 1; attempt <= 3; attempt++) {
      const before = await win.evaluate(() => (globalThis as unknown as HeldHooks).__siteoriginPerf?.handed?.() ?? -1);
      await cdp.send('HeapProfiler.collectGarbage');
      await win.evaluate(
        (a) =>
          (globalThis as unknown as HeldHooks).__siteoriginPerf?.held?.({ scenario: 'memoryPanels', label: a.label, attempt: a.attempt }),
        { label, attempt }
      );
      const mark = (await ctx.waitTrace((t) => !!t.first('editor.held', heldAt(label, attempt)), 10_000)).first(
        'editor.held',
        heldAt(label, attempt)
      );
      if (!mark || mark.attrs?.handed === before) return;
    }
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}
const heldAt =
  (label: string, attempt?: number) =>
  (r: PerfRecord): boolean =>
    r.proc === 'renderer' &&
    r.attrs?.scenario === 'memoryPanels' &&
    r.attrs?.label === label &&
    (attempt === undefined || r.attrs?.attempt === attempt);

export const memoryPanels: Scenario = {
  name: 'memoryPanels',
  after: 'launch',
  memory: true,
  deadlineMs: 15 * 60_000,
  description: `The memory of every process of the app, and how many project snapshots the editor still holds, at rest with the fixture open after every sidebar and dock view has been shown, and again after ${PANEL_EDITS} edits of the home hero's Heading in the Inspector, another sidebar view and dock view shown before each.`,
  async run(ctx) {
    const { win, fixture } = ctx;
    const probe = ctx.memory;
    if (!probe) throw new Error('the memoryPanels scenario was run without a memory probe');
    // The editor follows the project's snapshots from before the project opens.
    await win.evaluate(() => (globalThis as unknown as HeldHooks).__siteoriginPerf?.trackHeld?.());
    // Opened as `open` opens it, after the files have settled, to the canvas reporting the home page ready to edit.
    const wait = ctx.restoredAt + FILES_SETTLE_MS - Date.now();
    if (wait > 0) await sleep(wait);
    await openFromWelcome(ctx);
    const ready = (t: Trace) => {
      const asked = t.first('open.requested', inProc('renderer'));
      return asked ? t.first('canvas.ready', homeReady(fixture), asked.t) : undefined;
    };
    expect(ready(await ctx.waitTrace((t) => !!ready(t), 15_000)), 'the canvas never reported the home page ready to edit');
    await checkOpened(ctx);
    const before = await snapshotOf(win);
    expect(before, 'no project is open');
    // Every view shown once, so none holds the project as it was opened (those that cover the canvas put away again);
    // then the hero chosen in Layers and its Heading shown in the Inspector, where every edit is made.
    for (const id of PANEL_DOCK_VIEWS) await showDockView(win, id);
    for (const id of PANEL_SIDE_VIEWS) {
      await showSideView(win, id);
      if (COVERING_VIEWS[id]) {
        await win.locator(`.rail [data-rail="${id}"]`).click();
        await win.locator('#editor-sidebar').waitFor({ state: 'hidden', timeout: 15_000 });
      }
    }
    await showSideView(win, 'layers');
    await win.locator('#editor-sidebar').getByRole('treeitem', { name: HERO_NAME }).first().click();
    await showDockView(win, 'inspect');
    const field = win.getByRole('textbox', { name: 'Heading', exact: true }).first();
    /** Whether the Inspector shows the hero's Heading (within 15 s): a panel shown again that is not up to date has none. */
    const headingShown = () =>
      field.waitFor({ timeout: 15_000 }).then(
        () => true,
        () => false
      );
    expect(await headingShown(), `the Inspector, shown with the ${HERO_NAME} chosen in Layers, has no Heading`);
    // Hidden, not gone: every view's content stays the same elements through the edits.
    const views = await tagPanels(win);
    expect(
      views.length === EVERY_PANEL.length && views.every(Boolean),
      `only ${views.filter(Boolean).length} of the sidebar's and dock's ${views.length} panels are in the page`
    );
    await sleep(WORKSPACE_SAVE_WAIT_MS);
    await probe.rest('edit0');
    await markHeld(ctx, 'edit0');
    const heading = (i: number) =>
      i === 0
        ? (findHeading(before.state.pages[fixture.homePageId], fixture.heroId)?.heading ?? fixture.heading)
        : `Panels memory heading ${ctx.iteration}.${i}`;
    const applied = async (n: number) => {
      const shown = (x: Trace) =>
        x.first('canvas.revisionApplied', atRevision(before.revision + n)) ??
        x.first('canvas.ready', (r) => homeReady(fixture)(r) && r.attrs?.revision === before.revision + n);
      expect(shown(await ctx.waitTrace((x) => !!shown(x), 30_000)), `the canvas never reported edit ${n} applied`);
    };
    /** A step of edit `i`, named in what it throws. */
    const step = async <T>(i: number, what: string, work: () => Promise<T>): Promise<T> => {
      try {
        return await work();
      } catch (e) {
        if (e instanceof PredicateError) throw e;
        throw new Error(`before edit ${i}, ${what}: ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    for (let i = 1; i <= PANEL_EDITS; i++) {
      // Another dock view, then another sidebar view, each shown while the rest are hidden at the revision each was
      // last shown at; then the Inspector, shown again, up to date at once.
      const dock = PANEL_DOCK_VIEWS[(i - 1) % PANEL_DOCK_VIEWS.length];
      await step(i, `showing the dock's ${dock} view`, () => showDockView(win, dock));
      const side = PANEL_SIDE_TURNS[(i - 1) % PANEL_SIDE_TURNS.length];
      await step(i, `showing the sidebar's ${side} view`, () => showSideView(win, side));
      await step(i, 'showing the Inspector again', () => showDockView(win, 'inspect'));
      expect(await headingShown(), `the Inspector, shown again before edit ${i}, has no Heading`);
      const named = (await inspectorName(win).first().textContent())?.trim();
      expect(
        named === HERO_NAME,
        `the Inspector, shown again before edit ${i}, names ${named ? `“${named}”` : 'nothing'}, not the ${HERO_NAME}`
      );
      const was = await field.inputValue();
      expect(was === heading(i - 1), `the Inspector, shown again before edit ${i}, shows the Heading “${was}”, not “${heading(i - 1)}”`);
      await field.fill(heading(i));
      await win.keyboard.press('Tab');
      await preview(win)
        .getByRole('heading', { name: heading(i), exact: true, level: 1 })
        .first()
        .waitFor({ timeout: 60_000 });
      await applied(i);
      await sleep(EDIT_PACE_MS);
    }
    const after = await snapshotOf(win);
    expect(
      after && after.revision === before.revision + PANEL_EDITS,
      `the edits left the project at revision ${after?.revision}, not ${before.revision + PANEL_EDITS}`
    );
    expect(
      findHeading(after.state.pages[fixture.homePageId], fixture.heroId)?.heading === heading(PANEL_EDITS),
      'the project does not hold the last heading on the home hero'
    );
    const doc = join(ctx.projectDir, 'siteorigin', 'pages', `${fixture.homePageId}.json`);
    const saved = existsSync(doc) ? (JSON.parse(readFileSync(doc, 'utf8')) as unknown) : null;
    expect(
      findHeading(saved, fixture.heroId)?.heading === heading(PANEL_EDITS),
      'the home page’s document on disk does not hold the last heading on the home hero'
    );
    const still = await panelsKept(win);
    expect(
      still.length === views.length && still.every(Boolean),
      `${still.filter((x) => !x).length} of the panels were replaced or left the page while hidden`
    );
    await sleep(WORKSPACE_SAVE_WAIT_MS);
    await probe.rest(`edit${PANEL_EDITS}`);
    await markHeld(ctx, `edit${PANEL_EDITS}`);
    // After the readings, panels shown again catch up at once with what changed while they were hidden: the Inspector
    // with the last edit taken back, Layers with the selection cleared.
    await showDockView(win, 'styles');
    await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.undo());
    // What the undo put back, as the project holds it (changes of one field a few seconds apart are one step of History).
    let back: string | undefined;
    for (let i = 0; i < 100 && back === undefined; i++) {
      const now = await snapshotOf(win);
      if (now && now.revision > before.revision + PANEL_EDITS)
        back = findHeading(now.state.pages[fixture.homePageId], fixture.heroId)?.heading;
      else await sleep(100);
    }
    expect(
      back !== undefined && back !== heading(PANEL_EDITS),
      `the undo put ${back === undefined ? 'nothing' : 'the same heading'} back on the ${HERO_NAME}`
    );
    await preview(win).getByRole('heading', { name: back, exact: true, level: 1 }).first().waitFor({ timeout: 60_000 });
    await showDockView(win, 'inspect');
    const undone = (await field.isVisible()) ? await field.inputValue() : null;
    expect(
      undone === back,
      `the Inspector, shown again after an undo while it was hidden, shows the Heading ${undone === null ? 'not at all' : `“${undone}”`}, not “${back}”`
    );
    await showSideView(win, 'pages');
    for (let i = 0; i < 4 && (await heroChip(win).count()); i++) await win.keyboard.press('Escape');
    expect(!(await heroChip(win).count()), `the ${HERO_NAME} is still selected after Escape`);
    await showSideView(win, 'layers');
    const chosen = await win.locator('#editor-sidebar').getByRole('treeitem', { name: HERO_NAME, selected: true }).count();
    expect(chosen === 0, `Layers, shown again after the selection was cleared while it was hidden, still has the ${HERO_NAME} selected`);
  },
  measure(trace, _fixture, readings = []) {
    const m = new Collector();
    const reading = (label: string) => readings.find((r) => r.label === label && r.kind === 'rest');
    for (const label of PANEL_READINGS) {
      readingMetrics(m, label, reading(label));
      // How many project snapshots, and distinct states of the project, the editor still held at the reading.
      // The last count made for the reading (markHeld counts again when a snapshot arrived meanwhile); one the editor
      // could not make (it was never asked to follow them) is missing, never a zero.
      const held = trace.all('editor.held', heldAt(label)).at(-1);
      const counted = held && typeof held.attrs?.snapshots === 'number' && typeof held.attrs?.states === 'number' ? held : undefined;
      if (m.need(`editor.held ${label}`, counted)) {
        m.count(`held.${label}.snapshots`, counted!.attrs!.snapshots as number);
        m.count(`held.${label}.states`, counted!.attrs!.states as number);
      }
    }
    growthMetrics(m, 'panelEdits', reading('edit0'), reading(`edit${PANEL_EDITS}`));
    return m;
  }
};

// ---------------------------------------------------------------------------
// memoryBrowse
// ---------------------------------------------------------------------------

/** How many of the fixture's own pages `memoryBrowse` shows on the canvas, one after another, from the Pages panel. */
export const BROWSE_PAGES = 20;
/** How many saved components it then shows the live preview of, by resting the pointer on their tiles in Insert. */
export const BROWSE_PREVIEWS = 6;
/** The readings `memoryBrowse` takes, in order: on the canvas, after the pages, after the component previews. */
export const BROWSE_READINGS = ['canvas', `pages${BROWSE_PAGES}`, 'previews'] as const;
/** Its growths: what the pages left behind, what the previews did, and the two together. */
export const BROWSE_GROWTHS = [
  ['visits', 'canvas', `pages${BROWSE_PAGES}`],
  ['peeks', `pages${BROWSE_PAGES}`, 'previews'],
  ['browse', 'canvas', 'previews']
] as const;

/** Wait for `what` to be on the page (or gone): a check of the scenario's, failing with `message` when it is not. */
async function shows(
  what: Locator,
  message: string,
  timeout = 15_000,
  state: 'visible' | 'attached' | 'detached' = 'visible'
): Promise<void> {
  const ok = await what
    .first()
    .waitFor({ state, timeout })
    .then(() => true)
    .catch(() => false);
  expect(ok, message);
}

/** The fixture's own pages (`/fixture-NNN/`) in their order, each with its address and the card it places (if any). */
export function fixturePages(state: ProjectState): Array<{ id: string; route: string; title: string; card: string | null }> {
  const cardOf = (n: number) =>
    Object.values(state.components).some((d) => d.owner === 'project' && d.name === `Fixture card ${String(n).padStart(2, '0')}`)
      ? `Card ${String(n).padStart(2, '0')}`
      : null;
  return state.site.pageOrder
    .map((id) => state.pages[id])
    .filter((p) => p && /^\/fixture-\d{3}\/$/.test(p.route))
    .map((p) => ({ id: p.id, route: p.route, title: p.title, n: Number(p.route.slice(9, 12)) }))
    .sort((a, b) => a.n - b.n)
    .map(({ n, ...p }) => ({ ...p, card: cardOf(n) }));
}

export const memoryBrowse: Scenario = {
  name: 'memoryBrowse',
  after: 'launch',
  memory: true,
  deadlineMs: 10 * 60_000,
  description: `The memory of every process of the app with the fixture open on the canvas, after showing ${BROWSE_PAGES} of its pages there one after another, and after resting on ${BROWSE_PREVIEWS} saved components in Insert until each one's live preview shows it: what a session of looking around leaves the preview's server holding.`,
  async run(ctx) {
    const { win, fixture } = ctx;
    const probe = ctx.memory;
    if (!probe) throw new Error('the memoryBrowse scenario was run without a memory probe');
    // Opened as `open` opens it, after the files have settled, to the canvas reporting the home page ready to edit.
    const wait = ctx.restoredAt + FILES_SETTLE_MS - Date.now();
    if (wait > 0) await sleep(wait);
    await openFromWelcome(ctx);
    const ready = (t: Trace) => {
      const asked = t.first('open.requested', inProc('renderer'));
      return asked ? t.first('canvas.ready', homeReady(fixture), asked.t) : undefined;
    };
    expect(ready(await ctx.waitTrace((t) => !!ready(t), 15_000)), 'the canvas never reported the home page ready to edit');
    await checkOpened(ctx);
    await probe.rest('canvas');

    // The pages, from the Pages panel: each shown on the canvas, ready to edit, with the card the fixture placed on it.
    const snap = await snapshotOf(win);
    expect(snap, 'no project is open');
    const pages = fixturePages(snap.state).slice(0, BROWSE_PAGES);
    expect(
      pages.length === BROWSE_PAGES && pages.every((p) => p.card),
      `the ${fixture.spec.name} fixture has ${pages.length} pages of its own with a card, not ${BROWSE_PAGES}: memoryBrowse needs the large fixture`
    );
    const pagesRail = win.locator('.rail button[data-rail="pages"]');
    if ((await pagesRail.getAttribute('aria-pressed')) !== 'true') await pagesRail.click();
    const frame = preview(win);
    const shownPath = () =>
      frame.locator('html').evaluate(() => (globalThis as unknown as { location: { pathname: string } }).location.pathname);
    for (const page of pages) {
      await win.locator(`[data-page="${page.id}"]`).first().click();
      // The canvas goes to another page inside its frame, as a visitor's link does: no new page load to report ready.
      for (const until = Date.now() + 60_000; (await shownPath().catch(() => '')) !== page.route; await sleep(50))
        expect(Date.now() < until, `the canvas never showed ${page.title} (${page.route})`);
      await frame.locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 30_000 });
      await frame.getByRole('heading', { name: page.card!, exact: true, level: 3 }).first().waitFor({ timeout: 30_000 });
    }
    await probe.rest(`pages${BROWSE_PAGES}`);

    // The live previews: Insert's saved components, all shown, and the pointer rested on one tile after another until
    // the preview beside the panel shows that component. Insert photographs the tiles in view meanwhile.
    const insert = win.locator('.rail button[data-rail="insert"]');
    if ((await insert.getAttribute('aria-pressed')) !== 'true') await insert.click();
    await win
      .locator('#editor-sidebar button.insert-more', { hasText: `Show all ${fixture.projectComponents} components` })
      .click({ timeout: 15_000 });
    // The tiles in view photographed first, each from a component preview of its own.
    await thumbsShown(win, fixture.projectComponents, 'opening Insert');
    await thumbsQuiet(ctx, 'opening Insert');
    const cards = Object.values(snap.state.components)
      .filter((d) => d.owner === 'project' && /^Fixture card \d{2}$/.test(d.name))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, BROWSE_PREVIEWS);
    expect(cards.length === BROWSE_PREVIEWS, `the fixture has ${cards.length} cards to preview, not ${BROWSE_PREVIEWS}`);
    const peek = win.locator('.insert-peek.lib');
    for (const card of cards) {
      const tile = win
        .locator('#editor-sidebar button.insert-tile.project[data-kind="component"]')
        .filter({ has: win.locator(`[data-definition-id="${card.id}"]`) })
        .first();
      await tile.scrollIntoViewIfNeeded();
      await tile.hover();
      await shows(
        peek.locator('.insert-peek-name strong', { hasText: card.name }),
        `resting on ${card.name} in Insert opened no preview of it`
      );
      // The preview's own page, served by the dev server, with the component mounted on it and showing its heading. The
      // editor's sizing of it afterwards (data-preview-state) is not waited for: it can miss the frame's answers and
      // give up, which says nothing of what the server did.
      const shot = win.frameLocator('.insert-peek.lib iframe');
      const mounted = () =>
        shot
          .locator('html')
          .evaluate(
            () => (globalThis as unknown as { __siteoriginPreview?: { mounted?: boolean } }).__siteoriginPreview?.mounted === true,
            undefined,
            { timeout: 1000 }
          )
          .catch(() => false);
      for (const until = Date.now() + 30_000; !(await mounted()); await sleep(100))
        expect(Date.now() < until, `the live preview of ${card.name} never mounted it`);
      await shows(
        shot.locator('h3', { hasText: `Card ${card.name.slice(-2)}` }),
        `the live preview of ${card.name} does not show its heading`,
        15_000,
        'attached'
      );
    }
    // Pointer away, the last preview closes (and is released); Insert closed once its thumbnails are drawn.
    await win.mouse.move(2, 2);
    await shows(peek, 'the last live preview did not close once the pointer left it', 15_000, 'detached');
    await thumbsQuiet(ctx, 'the component previews');
    await insert.click();
    await thumbsQuiet(ctx, 'after the component previews');
    const after = await snapshotOf(win);
    expect(
      after && after.revision === snap.revision,
      `looking around changed the project: revision ${after?.revision}, not ${snap.revision}`
    );
    await probe.rest('previews');
  },
  measure(_trace, _fixture, readings = []) {
    const m = new Collector();
    const reading = (label: string) => readings.find((r) => r.label === label && r.kind === 'rest');
    for (const label of BROWSE_READINGS) readingMetrics(m, label, reading(label));
    for (const [name, from, to] of BROWSE_GROWTHS) growthMetrics(m, name, reading(from), reading(to));
    return m;
  }
};

// ---------------------------------------------------------------------------
// aiMemory
// ---------------------------------------------------------------------------

/** How many requests `aiMemory` makes one after another; its last reading follows the last of them. */
export const AI_MEMORY_RUNS = 10;
/** The readings `aiMemory` takes, in order, and their kinds. */
export const AI_MEMORY_READINGS = [
  ['aiIdle', 'rest'],
  ['aiRun', 'peak'],
  ['aiDone', 'rest'],
  [`aiDone${AI_MEMORY_RUNS}`, 'rest']
] as const;
/** The scripted model's answer to request `n`, each its own, so the log is known to hold this request's. */
export const aiMemoryReply = (n: number) => `${BATCH_REPLY} (request ${n})`;

/**
 * One request of `aiMemory`, ready to send: in Edit mode, limited to the home page, the scripted model's batch of
 * BATCH_OPERATIONS operations worked out from the project as it is now and the request typed into the composer.
 */
async function prepareBatchRequest(ctx: ScenarioContext, server: MockOpenAIServer, n: number) {
  const { win, fixture } = ctx;
  const asking = win.getByRole('button', { name: /^What your next message does: Ask/ });
  if (await asking.count()) {
    await asking.first().click();
    await win.getByRole('menuitemradio', { name: /^Edit/ }).click();
  }
  const before = await snapshotOf(win);
  expect(before, 'no project is open');
  const title = before.state.pages[fixture.homePageId].title;
  const limited = win.getByRole('button', { name: `What the AI may change: ${title}`, exact: true });
  if (!(await limited.count())) {
    await win
      .getByRole('button', { name: /^What the AI may change: / })
      .first()
      .click();
    await win
      .getByRole('menuitemradio', { name: /^This page/ })
      .or(win.getByRole('menuitem', { name: /^This page/ }))
      .first()
      .click();
  }
  expect(await limited.count(), `request ${n} is not limited to the home page`);
  const { operations, final } = batchOperations(before.state, fixture.homePageId, `${ctx.iteration}-${n}`);
  expect(
    operations.length === BATCH_OPERATIONS && final.size > BATCH_OPERATIONS / 2,
    `the home page has ${final.size} text properties to rewrite, too few for a batch of ${BATCH_OPERATIONS}`
  );
  const heading = final.get(`${fixture.heroId}:heading`);
  expect(heading, 'the batch does not rewrite the home hero’s heading');
  server.script(toolCallReply('apply_operations', { expectedRevision: before.revision, operations }));
  server.respond = () => textReply(aiMemoryReply(n));
  await composer(win).fill(BATCH_REQUEST);
  // Choosing the mode and the scope saves the workspace 300 ms later: that lands before the request is sent.
  await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
  return { n, before, final, heading };
}

type BatchRequest = Awaited<ReturnType<typeof prepareBatchRequest>>;

/**
 * Send a prepared request, until the preview shows its heading and the request has ended: the stretch a peak is read
 * over, which asks the app for nothing of its own (checkBatchRequest asks for the project afterwards).
 */
async function sendBatchRequest(ctx: ScenarioContext, req: BatchRequest) {
  const { win } = ctx;
  await win.keyboard.press('Enter');
  await preview(win).getByRole('heading', { name: req.heading, exact: true, level: 1 }).first().waitFor({ timeout: 120_000 });
  await win.waitForFunction(
    (reply) => {
      const doc = (globalThis as unknown as DomPage).document;
      return !doc.querySelector('.run-strip') && ([...doc.querySelectorAll('.chat-log .msg-ai')].at(-1)?.textContent ?? '').includes(reply);
    },
    aiMemoryReply(req.n),
    { timeout: 120_000 }
  );
}

/** That a sent request did its job: in the project, on disk and on the canvas. */
async function checkBatchRequest(ctx: ScenarioContext, req: BatchRequest) {
  const { win, fixture } = ctx;
  const after = await snapshotOf(win);
  expect(
    after && after.revision === req.before.revision + 1,
    `request ${req.n} left the project at revision ${after?.revision}, not ${req.before.revision + 1}`
  );
  expect(
    holdsBatch(after.state.pages[fixture.homePageId], req.final),
    `the project does not hold every text request ${req.n} wrote on the home page`
  );
  const doc = join(ctx.projectDir, 'siteorigin', 'pages', `${fixture.homePageId}.json`);
  expect(
    holdsBatch(existsSync(doc) ? JSON.parse(readFileSync(doc, 'utf8')) : null, req.final),
    `the home page’s document on disk does not hold every text request ${req.n} wrote`
  );
  const applied = await ctx.waitTrace((t) => !!t.first('canvas.revisionApplied', atRevision(after.revision)), 30_000);
  expect(applied.first('canvas.revisionApplied', atRevision(after.revision)), `the canvas never reported request ${req.n} applied`);
}

export const aiMemory: Scenario = {
  name: 'aiMemory',
  after: 'launch',
  memory: true,
  deadlineMs: 15 * 60_000,
  description: `The memory of every process of the app with the fixture open and the scripted model connected, before an AI request in Edit mode on the home page that makes one apply_operations call of ${BATCH_OPERATIONS} operations, at its peak while it runs, after it, and after ${AI_MEMORY_RUNS} such requests in a row.`,
  async run(ctx) {
    const { win } = ctx;
    const probe = ctx.memory;
    if (!probe) throw new Error('the aiMemory scenario was run without a memory probe');
    // Opened as `open` opens it, after the files have settled; not timed and not read.
    const wait = ctx.restoredAt + FILES_SETTLE_MS - Date.now();
    if (wait > 0) await sleep(wait);
    await openFromWelcome(ctx);
    await checkOpened(ctx);
    const server = await new MockOpenAIServer().start();
    try {
      // The scripted model, in native tool mode (no live provider), and the reload that takes the setting.
      await win.evaluate(
        (url) =>
          (globalThis as unknown as EditorPage).builder.app.setSettings({
            ai: {
              provider: 'local',
              models: { local: 'test-model' },
              local: { baseURL: url, allowRemote: false, toolMode: 'native', contextWindow: 131_072 }
            }
          } as never),
        server.baseURL
      );
      await win.reload();
      await win.locator('.editor').waitFor({ timeout: 60_000 });
      await preview(win).locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 60_000 });
      await showAi(win);
      await composer(win).waitFor({ timeout: 15_000 });
      const start = await snapshotOf(win);
      expect(start, 'no project is open');
      const first = await prepareBatchRequest(ctx, server, 1);
      await probe.rest('aiIdle');
      await probe.peak('aiRun', () => sendBatchRequest(ctx, first));
      await checkBatchRequest(ctx, first);
      await probe.rest('aiDone');
      for (let n = 2; n <= AI_MEMORY_RUNS; n++) {
        const req = await prepareBatchRequest(ctx, server, n);
        await sendBatchRequest(ctx, req);
        await checkBatchRequest(ctx, req);
      }
      const after = await snapshotOf(win);
      expect(
        after && after.revision === start.revision + AI_MEMORY_RUNS,
        `the requests left the project at revision ${after?.revision}, not ${start.revision + AI_MEMORY_RUNS}`
      );
      expect(
        server.requests.length >= 2 * AI_MEMORY_RUNS,
        `the scripted model was asked ${server.requests.length} times for ${AI_MEMORY_RUNS} requests of two turns each`
      );
      await probe.rest(`aiDone${AI_MEMORY_RUNS}`);
    } finally {
      await server.stop();
    }
  },
  measure(_trace, _fixture, readings = []) {
    const m = new Collector();
    const reading = (label: string, kind: 'rest' | 'peak' = 'rest') => readings.find((r) => r.label === label && r.kind === kind);
    for (const [label, kind] of AI_MEMORY_READINGS) readingMetrics(m, label, reading(label, kind));
    growthMetrics(m, 'aiRun', reading('aiIdle'), reading('aiDone'));
    growthMetrics(m, 'aiRuns', reading('aiDone'), reading(`aiDone${AI_MEMORY_RUNS}`));
    return m;
  }
};

// ---------------------------------------------------------------------------
// welcome
// ---------------------------------------------------------------------------

/** The size of the empty app's window: the editor window's (src/main/app/window.ts), never shown. */
export const EMPTY_WINDOW = { width: 1480, height: 920 };
/** The empty app's page: nothing in it. */
export const EMPTY_PAGE = `data:text/html;charset=utf-8,${encodeURIComponent('<!doctype html><title>Empty</title>')}`;

/**
 * The switches the empty app sets: those the app sets in every automated launch that bear on what Chromium runs (the
 * mock keychain, src/main/app/launch.ts; a hidden window kept at full speed, headless-desktop.ts), so the two differ only in
 * what the app does. The app's own memory choices (#1043) are its own and not here.
 */
export const emptyAppSwitches = (platform: NodeJS.Platform = process.platform): string[] => [
  'use-mock-keychain',
  ...headlessSwitches(platform)
];

/**
 * The empty app's main script: Electron with those switches, its profile in `userData`, kept out of the Dock (as a
 * headless launch of the app is), and one hidden window of the editor's size with Electron's own defaults on an empty
 * page. What it holds is the floor any Electron app with one window holds on this machine.
 */
export function emptyAppMain(userData: string, switches: string[]): string {
  return [
    "const { app, BrowserWindow } = require('electron');",
    `app.setPath('userData', ${JSON.stringify(userData)});`,
    `app.setPath('crashDumps', ${JSON.stringify(join(userData, 'Crashpad'))});`,
    `for (const name of ${JSON.stringify(switches)}) app.commandLine.appendSwitch(name);`,
    "if (process.platform === 'darwin') app.setActivationPolicy('accessory');",
    "app.on('window-all-closed', () => app.quit());",
    'app.whenReady().then(() => {',
    `  const win = new BrowserWindow({ width: ${EMPTY_WINDOW.width}, height: ${EMPTY_WINDOW.height}, show: false });`,
    `  void win.loadURL(${JSON.stringify(EMPTY_PAGE)});`,
    '});',
    ''
  ].join('\n');
}

/** How long the empty app's launch, its reading and its quitting may each take: bounded, so its teardown always runs
 *  within the scenario's own deadline, and nothing of it is left for the next iteration. */
export const EMPTY_LAUNCH_MS = 60_000;
export const EMPTY_READING_MS = 90_000;
export const EMPTY_QUIT_MS = 30_000;

/** The empty app's own folders inside `dir`: its profile, and the home and temp folders the app's launches get too. */
function emptyPaths(dir: string) {
  const p = {
    root: dir,
    profile: join(dir, 'profile'),
    workspace: join(dir, 'documents'),
    projects: join(dir, 'documents', 'SiteOrigin'),
    imports: join(dir, 'imports'),
    exports: join(dir, 'exports'),
    home: join(dir, 'home'),
    tmp: join(dir, 'tmp'),
    artifacts: join(dir, 'artifacts')
  };
  for (const d of [p.home, p.tmp]) mkdirSync(d, { recursive: true });
  return p;
}

/**
 * The empty app launched as the runner launches the app (Playwright's Electron, this checkout's, with the environment
 * the app's launches get: their own home and temp folders), from a folder of its own under .tmp/perf, until its one
 * window has loaded its page: with its process's identity, for its teardown to check against. A launch that fails part
 * way ends what it started and removes the folder.
 */
async function launchEmptyApp(): Promise<{ app: ElectronApplication; win: Page; pid: number; root: ProcessEntry[]; dir: string }> {
  mkdirSync(join(ROOT, '.tmp', 'perf'), { recursive: true });
  const dir = mkdtempSync(join(ROOT, '.tmp', 'perf', 'empty-'));
  let app: ElectronApplication | null = null;
  let pid = 0;
  let root: ProcessEntry[] = [];
  try {
    const paths = emptyPaths(dir);
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'empty-electron-window', private: true, main: 'main.cjs' }) + '\n');
    writeFileSync(join(dir, 'main.cjs'), emptyAppMain(paths.profile, emptyAppSwitches()));
    app = await electron.launch({ args: ['.'], cwd: dir, env: sessionEnv(paths), timeout: EMPTY_LAUNCH_MS });
    pid = app.process().pid ?? 0;
    root = pid ? (await processTable()).filter((p) => p.pid === pid) : [];
    if (!pid || !root.length)
      throw new Error('the empty Electron window’s process could not be read, so it could not be told apart from others when it ends');
    const launched = app;
    const win = await withDeadline(
      (async () => {
        const w = launched.windows()[0] ?? (await launched.waitForEvent('window', { timeout: EMPTY_LAUNCH_MS }));
        await w.waitForURL((u) => u.protocol === 'data:', { waitUntil: 'load', timeout: EMPTY_LAUNCH_MS });
        await w.setViewportSize({ width: 1440, height: 900 });
        return w;
      })(),
      EMPTY_LAUNCH_MS,
      'the empty Electron window'
    );
    return { app, win, pid, root, dir };
  } catch (e) {
    if (app) await closeEmptyApp(app, pid, root, dir);
    else rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

/**
 * Quit the empty app (for a while), then end anything of it left, whatever state Playwright's connection to it is in
 * (`known`: every process seen as its), and remove its folder. Processes that will not end fail the scenario.
 */
async function closeEmptyApp(app: ElectronApplication, pid: number, known: ProcessEntry[], dir: string) {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([app.close().catch(() => undefined), new Promise<void>((r) => (timer = setTimeout(r, EMPTY_QUIT_MS)))]);
  clearTimeout(timer);
  try {
    if (pid) {
      const { survivors } = await killTree(pid, { known });
      expect(!survivors.length, `the empty Electron window’s processes would not end (${survivors.map((s) => s.pid).join(', ')})`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Welcome as `launch` left it: the theme catalogue received, the fixture among its recent projects, New project, Open
 * project… and Settings there and enabled, no project open, nothing shown. A build that left any of it out would hold
 * less memory without being the same Welcome.
 */
async function checkWelcome(ctx: ScenarioContext) {
  const { win, app } = ctx;
  const received = (t: Trace) => t.first('launch.catalogueReceived', inProc('renderer'));
  expect(received(await ctx.waitTrace((t) => !!received(t), 15_000)), 'the theme catalogue never reached the editor on Welcome');
  expect(await win.locator('.welcome').isVisible(), 'Welcome is not the screen');
  const card = win.locator('.recent-card', { hasText: ctx.fixture.spec.title }).first();
  expect((await card.isVisible()) && (await card.isEnabled()), 'Welcome does not list the fixture among its recent projects');
  for (const [label, button] of [
    ['New project', win.locator('.welcome-action', { hasText: 'New project' })],
    ['Open project…', win.locator('.welcome-action', { hasText: 'Open project…' })],
    ['App settings', win.getByRole('button', { name: 'App settings', exact: true })]
  ] as const) {
    const b = button.first();
    expect((await b.isVisible()) && (await b.isEnabled()), `${label} is not on Welcome, enabled`);
  }
  expect(
    (await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot())) === null,
    'a project is open on Welcome'
  );
  expect(
    !(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible()))),
    'a window was shown: the run must stay headless'
  );
}

/** The empty app as launched: one window, never shown, on the empty page, whose page Playwright has looked into as the
 *  app's checks look into Welcome (so its injected scripts are in both pages). */
async function checkEmpty(app: ElectronApplication, win: Page) {
  const windows = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((w) => ({ visible: w.isVisible(), url: w.webContents.getURL() }))
  );
  expect(
    windows.length === 1 && windows[0].url === EMPTY_PAGE && (await win.title()) === 'Empty',
    'the empty Electron app does not have exactly one window on its empty page'
  );
  expect(!windows[0].visible, 'the empty Electron window was shown: the run must stay headless');
  await win.locator('body').first().waitFor({ state: 'attached', timeout: 10_000 });
  expect((await win.locator('body').count()) === 1, 'the empty Electron window has no page');
}

export const welcome: Scenario = {
  name: 'welcome',
  after: 'launch',
  memory: true,
  deadlineMs: 8 * 60_000,
  description:
    'The memory of every process of the app at rest on a fresh Welcome, beside an empty Electron window’s (Electron’s floor on this machine) read the same way, and the difference: the part that is the app’s own.',
  async run(ctx) {
    const probe = ctx.memory;
    if (!probe) throw new Error('the welcome scenario was run without a memory probe');
    await checkWelcome(ctx);
    await probe.rest('welcome');
    await checkWelcome(ctx);
    // Then the floor, while the app stays on Welcome: an empty Electron window, read the same way. Every step is
    // bounded, so its teardown always runs before the scenario's deadline.
    const empty = await launchEmptyApp();
    const seen: ProcessEntry[] = [...empty.root];
    try {
      await withDeadline(checkEmpty(empty.app, empty.win), EMPTY_LAUNCH_MS, 'the empty Electron window’s check');
      await withDeadline(
        probe.control(
          'empty',
          electronSource(empty.app, () => empty.win),
          seen
        ),
        EMPTY_READING_MS,
        'the empty Electron window’s reading'
      );
      await withDeadline(checkEmpty(empty.app, empty.win), EMPTY_LAUNCH_MS, 'the empty Electron window’s check');
    } finally {
      await closeEmptyApp(empty.app, empty.pid, seen, empty.dir);
    }
  },
  measure(_trace, _fixture, readings = []) {
    const m = new Collector();
    const reading = (label: string) => readings.find((r) => r.label === label && r.kind === 'rest');
    readingMetrics(m, 'welcome', reading('welcome'));
    readingMetrics(m, 'empty', reading('empty'));
    // What the app holds over Electron's floor: Welcome less the empty window, role by role.
    growthMetrics(m, 'overEmpty', reading('empty'), reading('welcome'));
    return m;
  }
};

// ---------------------------------------------------------------------------
// canvas
// ---------------------------------------------------------------------------

/** `canvas`' two timed windows: the wheel scrolling the page down and back with the hero selected, and the pointer
 *  sweeping across it. */
export const CANVAS_WINDOWS = ['scroll', 'sweep'] as const;
/** The scroll: this many wheel notches of this many pixels down, then as many back up, one every STEP_MS. */
export const SCROLL_STEPS = 30;
export const SCROLL_STEP = 60;
/** The sweep: two diagonals across the page, each this many pointer moves, one every STEP_MS. */
export const SWEEP_STEPS = 60;
/** About a frame between two inputs, as a wheel or a mouse at 60 Hz sends them. */
const STEP_MS = 16;
/** How far an outline may sit from the element it outlines (device-pixel snapping), in the editor's pixels. */
const OUTLINE_SLACK = 1.5;

/** What the editor's frames did in one window, as the injected watch below saw them. */
interface FramesSeen {
  frames: number;
  droppedFrames: number;
  longestFrameMs: number;
  longTasks: number;
  longTaskMs: number;
}
/**
 * The frame watch, run in the editor's page: every animation frame's time, and every long task (50 ms or more) of its
 * main thread, until it is stopped. Source text, not a function: the scripts' compiler wraps a named function in a
 * helper the page does not have.
 */
const WATCH_FRAMES = `(() => {
  const w = { times: [], long: [], on: true };
  const po = new PerformanceObserver((list) => { for (const e of list.getEntries()) w.long.push(e.duration); });
  po.observe({ type: 'longtask' });
  w.tick = (t) => { if (!w.on) return; w.times.push(t); requestAnimationFrame(w.tick); };
  w.stop = () => { w.on = false; for (const e of po.takeRecords()) w.long.push(e.duration); po.disconnect(); return { times: w.times, long: w.long }; };
  requestAnimationFrame(w.tick);
  globalThis.__perfFrames = w;
})()`;
const STOP_FRAMES = 'globalThis.__perfFrames.stop()';

/** Start watching the editor's frames. The scenario's own, injected for the window and stopped after it: nothing of
 *  the app's. */
async function watchFrames(win: Page) {
  await win.evaluate(WATCH_FRAMES);
}

/** Stop the watch and say what it saw: a frame later than `periodMs` after the one before stands for the frames it
 *  dropped (one interval of two periods is one dropped frame). */
export function framesOf(times: number[], long: number[], periodMs: number): FramesSeen {
  let dropped = 0;
  let longest = 0;
  for (let i = 1; i < times.length; i++) {
    const dt = times[i] - times[i - 1];
    longest = Math.max(longest, dt);
    dropped += Math.max(0, Math.round(dt / periodMs) - 1);
  }
  return {
    frames: times.length,
    droppedFrames: dropped,
    longestFrameMs: longest,
    longTasks: long.length,
    longTaskMs: long.reduce((n, d) => n + d, 0)
  };
}
async function framesSeen(win: Page, periodMs: number): Promise<FramesSeen> {
  const { times, long } = (await win.evaluate(STOP_FRAMES)) as { times: number[]; long: number[] };
  return framesOf(times, long, periodMs);
}

/** The editor's frame period at rest: the median time between its animation frames over a second of doing nothing. */
async function framePeriod(win: Page): Promise<number> {
  await watchFrames(win);
  await sleep(1000);
  const { times } = (await win.evaluate(STOP_FRAMES)) as { times: number[] };
  return median(times.slice(1).map((t, i) => t - times[i]));
}

type Box = { x: number; y: number; width: number; height: number };
/** The page's scroll position once it has stopped moving (two readings 100 ms apart agree). */
async function settledScroll(frame: FrameLocator): Promise<number> {
  const read = () => frame.locator('html').evaluate(() => (globalThis as unknown as { scrollY: number }).scrollY);
  let was = await read();
  for (let i = 0; i < 50; i++) {
    await sleep(100);
    const now = await read();
    if (now === was) return now;
    was = now;
  }
  return was;
}

/** Whether `drawn` (an outline, in the editor) outlines one of `boxes` (the page's, shown at `frame` scaled by `z`), with
 *  the breathing room an outline may have (0 or 6 px). */
function outlines(drawn: Box, boxes: Box[], frame: Box, z: number): boolean {
  return boxes.some((b) =>
    [0, 6].some((pad) => {
      const x = frame.x + b.x * z - pad;
      const y = frame.y + b.y * z - pad;
      return (
        Math.abs(drawn.x - x) <= OUTLINE_SLACK &&
        Math.abs(drawn.y - y) <= OUTLINE_SLACK &&
        Math.abs(drawn.width - (b.width * z + pad * 2)) <= OUTLINE_SLACK * 2 &&
        Math.abs(drawn.height - (b.height * z + pad * 2)) <= OUTLINE_SLACK * 2
      );
    })
  );
}

/**
 * How many times a window (or the outlines' check) is tried. A machine busy with other work can tell the app of the
 * project's files changing on disk (they were put back before the launch) seconds late: the app reads the project
 * again, or the preview reloads its page, and a window that happens in measures a page loading instead. Such a window
 * is done again; the one measured is the last, which nothing reloaded. Each arm is held to the same rule.
 */
const WINDOW_TRIES = 5;
/** Longer than any one input takes: one still not taken went to a page that was reloading under it. */
const INPUT_MS = 5_000;
const input = (p: Promise<void>, what: string) => withDeadline(p, INPUT_MS, what);

/** The preview loaded a page, or the project was read again from disk, between two times. */
const reloadedIn = (t: Trace, from: number, to: number) =>
  !!t.first('canvas.ready', inProc('renderer'), from, to) || !!t.first('session.reloadFromDisk', inProc('main'), from, to);

/** The editor's mark for one edge of one of `canvas`' windows, in one attempt (any attempt without one). */
const atWindow =
  (window: string, edge: 'start' | 'end', attempt?: number) =>
  (r: PerfRecord): boolean =>
    r.proc === 'renderer' &&
    r.attrs?.scenario === 'canvas' &&
    r.attrs?.window === window &&
    r.attrs?.edge === edge &&
    (attempt === undefined || r.attrs?.attempt === attempt);
/** The window's mark in its last attempt: the one measured. */
function lastWindow(t: Trace, window: string, edge: 'start' | 'end'): PerfRecord | undefined {
  const all = t.all('canvas.window', atWindow(window, edge));
  const last = Math.max(...all.map((r) => (typeof r.attrs?.attempt === 'number' ? r.attrs.attempt : 0)));
  return all.find((r) => (typeof r.attrs?.attempt === 'number' ? r.attrs.attempt : 0) === last);
}

/** How long nothing must have reloaded before a window starts. The reloads come in bursts up to about 4 s apart. */
const QUIET_MS = 3000;
/** Until the page is there, editing, and nothing has reloaded for QUIET_MS (30 s at most), then the settle time. */
async function settledAgain(ctx: ScenarioContext) {
  await preview(ctx.win).locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 60_000 });
  for (let i = 0; i < 60 && reloadedIn(await ctx.waitTrace(() => true, 0), Date.now() - QUIET_MS, Infinity); i++) await sleep(500);
  await sleep(ctx.settleMs);
}

/** `body` done again, up to WINDOW_TRIES times, while a reload happens during it; what it threw stands otherwise. */
async function undisturbed(ctx: ScenarioContext, what: string, body: (attempt: number) => Promise<void>) {
  for (let attempt = 1; ; attempt++) {
    const t0 = Date.now() - 100;
    let failed: unknown = null;
    try {
      await body(attempt);
    } catch (e) {
      failed = e;
    }
    await sleep(500);
    if (!reloadedIn(await ctx.waitTrace(() => true, 0), t0, Infinity)) {
      if (failed) throw failed;
      return;
    }
    if (attempt >= WINDOW_TRIES)
      throw new Error(`the preview reloaded during ${what} ${WINDOW_TRIES} times (the project’s files kept changing on disk)`);
    await settledAgain(ctx);
  }
}

/** One of `canvas`' windows: its edges marked, with what the frame watch saw on the end, done again if a reload
 *  happened during it. */
async function inWindow(ctx: ScenarioContext, window: (typeof CANVAS_WINDOWS)[number], periodMs: number, body: () => Promise<void>) {
  await undisturbed(ctx, `the ${window}`, async (attempt) => {
    // From the page's top every time: a page loaded again can come back where it was scrolled to.
    const frame = preview(ctx.win);
    await frame
      .locator('html')
      .evaluate(() => (globalThis as unknown as { scrollTo(o: object): void }).scrollTo({ top: 0, behavior: 'instant' }));
    expect((await settledScroll(frame)) === 0, `the page would not go back to its top before the ${window}`);
    await sleep(500);
    await watchFrames(ctx.win);
    await ctx.mark('canvas.window', { scenario: 'canvas', window, edge: 'start', attempt });
    try {
      await body();
    } finally {
      await ctx.mark('canvas.window', { scenario: 'canvas', window, edge: 'end', attempt, ...(await framesSeen(ctx.win, periodMs)) });
    }
  });
}

export const canvas: Scenario = {
  name: 'canvas',
  after: 'open',
  description:
    'With the home hero selected, scroll the home page down and back with the wheel, then sweep the pointer across it, and check the outlines sit on what they outline.',
  async run(ctx) {
    const { win, fixture } = ctx;
    const before = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
    expect(before, 'no project is open');
    const shownHeading = findHeading(before.state.pages[fixture.homePageId], fixture.heroId)?.heading ?? fixture.heading;
    const frame = preview(win);
    // Not timed: the hero selected by a click on it, from nothing selected, as the selection toolbar shows. Done again
    // if the page reloads under the click (see WINDOW_TRIES).
    await settledAgain(ctx);
    await undisturbed(ctx, 'selecting the hero', async () => {
      for (let i = 0; i < 4 && (await heroChip(win).count()); i++) await win.keyboard.press('Escape');
      await frame.getByRole('heading', { name: shownHeading, exact: true, level: 1 }).first().click({ timeout: 15_000 });
      await heroChip(win).waitFor({ timeout: 15_000 });
    });
    const box = await win.locator('.frame-box iframe').boundingBox();
    expect(box, 'the preview frame has no box');
    const view = await frame.locator('html').evaluate(() => {
      const g = globalThis as unknown as {
        innerWidth: number;
        innerHeight: number;
        document: { documentElement: { scrollHeight: number } };
      };
      return { width: g.innerWidth, height: g.innerHeight, scrollable: g.document.documentElement.scrollHeight - g.innerHeight };
    });
    const z = box.width / view.width;
    const editorHeight = await win.evaluate(() => (globalThis as unknown as { innerHeight: number }).innerHeight);
    const shown = { x: box.x, y: box.y, width: box.width, height: Math.min(box.height, editorHeight - box.y) };
    // A notch moves the page by its pixels on screen: the page's own are larger while the canvas shows it zoomed out.
    const travel = Math.round((SCROLL_STEPS * SCROLL_STEP) / z);
    expect(view.scrollable >= travel, `the home page scrolls ${view.scrollable}px, short of the ${travel}px the scroll needs`);
    // The pointer rests over the page, a third of the way across: clear of the selection's spacing handles in the middle
    // of its edges and its Add buttons three quarters across, which take the wheel when they pass under it.
    await win.mouse.move(shown.x + shown.width * 0.3, shown.y + shown.height / 2);
    const periodMs = await framePeriod(win);
    expect(Number.isFinite(periodMs) && periodMs > 0, 'the editor drew no frames at rest');
    await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
    // A launch's late reports of the project's files being put back are let pass first (see WINDOW_TRIES).
    await settledAgain(ctx);
    await ctx.mark('scenario.start', { scenario: 'canvas', periodMs });

    // The wheel scrolls the page down and back up with the hero selected.
    await inWindow(ctx, 'scroll', periodMs, async () => {
      for (let i = 0; i < SCROLL_STEPS; i++) {
        await input(win.mouse.wheel(0, SCROLL_STEP), 'a wheel notch');
        await sleep(STEP_MS);
      }
      const down = await settledScroll(frame);
      for (let i = 0; i < SCROLL_STEPS; i++) {
        await input(win.mouse.wheel(0, -SCROLL_STEP), 'a wheel notch');
        await sleep(STEP_MS);
      }
      const up = await settledScroll(frame);
      // Images that load above the view as it scrolls make the page longer, and the browser keeps what shows in place, so
      // a scroll can end a little past where the notches alone would take it: it went most of the way each way.
      expect(down >= travel * 0.75, `the wheel scrolled the page from its top to ${down}px, short of the ${travel}px its notches go`);
      expect(down - up >= travel * 0.75, `the wheel brought the page back from ${down}px only to ${up}px`);
    });
    expect(await heroChip(win).count(), `the ${HERO_NAME} is no longer selected after the scroll`);

    // The pointer sweeps across the page, corner to corner and back across the other diagonal.
    await inWindow(ctx, 'sweep', periodMs, async () => {
      const legs = [
        [0.1, 0.05, 0.9, 0.95],
        [0.9, 0.05, 0.1, 0.95]
      ];
      for (const [x0, y0, x1, y1] of legs)
        for (let i = 0; i <= SWEEP_STEPS; i++) {
          const f = i / SWEEP_STEPS;
          await input(
            win.mouse.move(shown.x + shown.width * (x0 + (x1 - x0) * f), shown.y + shown.height * (y0 + (y1 - y0) * f)),
            'a pointer move'
          );
          await sleep(STEP_MS);
        }
      await sleep(300);
    });
    await ctx.waitTrace(
      (t) => !!t.first('canvas.hoverOutlined', inProc('renderer'), lastWindow(t, 'sweep', 'start')?.t ?? Infinity),
      5_000
    );

    // Not timed: scrolled part of the way down from the page's top, the selection's outline sits on the hero, half out of
    // view, and the hover's on an element of another of the page's sections under the pointer. From the top each time: a
    // page loaded again can come back where it was scrolled to.
    await undisturbed(ctx, 'the outlines’ check', async () => {
      await frame
        .locator('html')
        .evaluate(() => (globalThis as unknown as { scrollTo(o: object): void }).scrollTo({ top: 0, behavior: 'instant' }));
      await input(win.mouse.move(shown.x + shown.width * 0.3, shown.y + shown.height / 2), 'a pointer move');
      const top = await settledScroll(frame);
      for (let i = 0; i < 5; i++) {
        await input(win.mouse.wheel(0, SCROLL_STEP), 'a wheel notch');
        await sleep(STEP_MS);
      }
      const at = await settledScroll(frame);
      expect(at > top, 'the page did not scroll before the outlines were checked');
      const html = frame.locator('html');
      const { spot } = await html.evaluate(canvasTarget, { awayFrom: shownHeading });
      expect(spot, 'no element of another section is in view to hover');
      await input(win.mouse.move(box.x + spot.x * z, box.y + spot.y * z), 'a pointer move');
      await win.locator('.ov-hover').first().waitFor({ timeout: 10_000 });
      await sleep(500);
      const selected = await win.locator('.ov-selected').first().boundingBox();
      expect(
        selected && outlines(selected, (await html.evaluate(canvasTarget, { heading: shownHeading })).boxes, box, z),
        `the selection’s outline (${JSON.stringify(selected)}) is not on the ${HERO_NAME} after the scroll`
      );
      const hovered = await win.locator('.ov-hover').first().boundingBox();
      expect(
        hovered && outlines(hovered, (await html.evaluate(canvasTarget, { point: spot })).boxes, box, z),
        `the hover’s outline (${JSON.stringify(hovered)}) is not on what the pointer is over`
      );
    });
    await ctx.mark('scenario.end', { scenario: 'canvas' });
    await ctx.waitTrace(
      (t) => !!t.first('scenario.end', forScenario('canvas', 'renderer')) && !!t.first('scenario.end', forScenario('canvas', 'main'))
    );
  },
  measure(trace) {
    const m = new Collector();
    const begin = m.need('scenario.start (renderer)', trace.first('scenario.start', forScenario('canvas', 'renderer')));
    const period = begin?.attrs?.periodMs;
    if (typeof period === 'number') m.ms('canvas.framePeriodMs', period);
    else m.need('scenario.start (renderer, with the frame period)', undefined);
    for (const w of CANVAS_WINDOWS) {
      // The last attempt: any before it had a reload during it, and was done again.
      const start = m.need(`canvas.window ${w} start`, lastWindow(trace, w, 'start'));
      const end = m.need(
        `canvas.window ${w} end`,
        start && trace.first('canvas.window', atWindow(w, 'end', start.attrs?.attempt as number))
      );
      if (!start || !end) continue;
      const p = `canvas.${w}`;
      const gained = (name: string) => counter(end, name) - counter(start, name);
      m.since(`${p}.ms`, start, end);
      m.count(`${p}.canvasRenders`, gained('canvas.renders'));
      m.count(`${p}.rectReports`, gained('canvas.rectReports'));
      m.count(`${p}.rectReportsSame`, gained('canvas.rectReportsSame'));
      m.count(`${p}.hoverReports`, gained('canvas.hoverReports'));
      commits(m, trace, `${p}.rendererCommits`, start, end);
      if (trackless(start) || trackless(end)) m.need(`${p}.renders (the editor did not count component renders)`, undefined);
      else m.count(`${p}.renders`, gained('react.renders'));
      // The editor's state changed, and the selectors of its store hooks that ran for that or in a render.
      if (end.c?.['store.updates'] === undefined || end.c?.['store.selectorRuns'] === undefined)
        m.need(`${p}.storeUpdates, .selectorRuns (the editor did not count its store's updates and selectors)`, undefined);
      else {
        m.count(`${p}.storeUpdates`, gained('store.updates'));
        m.count(`${p}.selectorRuns`, gained('store.selectorRuns'));
      }
      // Each report from the page, handled with the render and commit it set off.
      const rectSpans = trace.all('canvas.rects', inProc('renderer'), start.t, end.t);
      const reports = [...rectSpans, ...trace.all('canvas.hover', inProc('renderer'), start.t, end.t)];
      if (!reports.length) m.need(`${p}: the page's reports (canvas.rects, canvas.hover spans)`, undefined);
      else {
        m.ms(`${p}.reportMs`, median(reports.map((r) => r.ms ?? NaN)));
        m.ms(
          `${p}.reportMsTotal`,
          reports.reduce((n, r) => n + (r.ms ?? NaN), 0)
        );
      }
      // The page's own time measuring where its outlines are, for each report of them it posted.
      const pageMs = rectSpans.map((r) => r.attrs?.pageMs);
      if (!rectSpans.length || pageMs.some((v) => typeof v !== 'number'))
        m.need(`${p}.pageMeasureMs (a report of the outlines without the page's time measuring them)`, undefined);
      else {
        m.ms(`${p}.pageMeasureMs`, median(pageMs as number[]));
        m.ms(
          `${p}.pageMeasureMsTotal`,
          (pageMs as number[]).reduce((n, v) => n + v, 0)
        );
      }
      for (const k of ['frames', 'droppedFrames', 'longTasks'] as const) {
        const v = end.attrs?.[k];
        if (typeof v === 'number') m.count(`${p}.${k}`, v);
        else m.need(`${p}.${k} (the frame watch)`, undefined);
      }
      // A watch that saw fewer than half the frames the window should have had stalled: its dropped frames say nothing.
      const frames = end.attrs?.frames;
      if (typeof frames === 'number' && typeof period === 'number' && frames < (end.t - start.t) / period / 2)
        m.need(`${p}.frames (the frame watch saw ${frames} frames in ${Math.round(end.t - start.t)} ms)`, undefined);
      for (const k of ['longTaskMs', 'longestFrameMs'] as const) {
        const v = end.attrs?.[k];
        if (typeof v === 'number') m.ms(`${p}.${k}`, v);
        else m.need(`${p}.${k} (the frame watch)`, undefined);
      }
    }
    // From the pointer moving onto an element in the page to the frame that paints its outline.
    const sweepStart = lastWindow(trace, 'sweep', 'start');
    const sweepEnd = sweepStart && trace.first('canvas.window', atWindow('sweep', 'end', sweepStart.attrs?.attempt as number));
    if (sweepStart && sweepEnd) {
      const outlined = trace.all('canvas.hoverOutlined', inProc('renderer'), sweepStart.t, sweepEnd.t);
      const waits = outlined.map((r) => r.t - (typeof r.attrs?.movedAt === 'number' ? r.attrs.movedAt : NaN));
      if (!outlined.length) m.need('canvas.hoverOutlined (no hover outlined in the sweep)', undefined);
      else if (waits.some((w) => !Number.isFinite(w)))
        m.need('canvas.hoverOutlined (a hover without the time the pointer moved)', undefined);
      else {
        m.count('canvas.sweep.hoversOutlined', outlined.length);
        m.ms('canvas.sweep.hoverOutlineMs', median(waits));
      }
    }
    return m;
  }
};

// ---------------------------------------------------------------------------
// outlineScroll
// ---------------------------------------------------------------------------

/** `outlineScroll`: the wheel scrolls the home page this many events of this many of the editor's pixels down and as
 *  many back up, one every STEP_MS, with the hero selected: about a frame apart, as a trackpad sends them (#1307). */
export const OUTLINE_SCROLL_STEPS = 24;
export const OUTLINE_SCROLL_STEP = 12;
/**
 * The markers the scenario puts in the page below the hero's bottom edge, which scroll as the page does: each 8 × 30
 * of the page's pixels, at a share of the page's width, starting this many of its pixels below the edge. Far enough
 * apart that an overlay crossing one (an outline, a hover's hairline or name) cannot hide the first rows of all three.
 * Left of the hover's name and the selection's spacing handle and Add button.
 */
const OUTLINE_MARKERS = [
  { x: 0.14, below: 0 },
  { x: 0.2, below: 40 },
  { x: 0.26, below: 80 }
];
/** The column the outline's bottom edge is read in, a share of the page's width: clear of the markers, the spacing
 *  handle in the middle of the edge and the Add button three quarters across. */
const OUTLINE_COLUMN = 0.4;
const MARKERS_ID = 'so-perf-outline-markers';

/** The record of one attempt of `outlineScroll`'s window (any attempt without one). */
const atOutline =
  (edge: string, attempt?: number) =>
  (r: PerfRecord): boolean =>
    r.proc === 'renderer' &&
    r.attrs?.scenario === 'outlineScroll' &&
    r.attrs?.edge === edge &&
    (attempt === undefined || r.attrs?.attempt === attempt);

/** The frames of the editor's window as Chromium composited them, from a CDP screencast, until `stop`. */
async function screencast(win: Page) {
  const cdp = await win.context().newCDPSession(win);
  const shots: Array<{ data: string; t: number }> = [];
  cdp.on('Page.screencastFrame', (f: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
    shots.push({ data: f.data, t: (f.metadata.timestamp ?? NaN) * 1000 });
    void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined);
  });
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  return {
    shots,
    stop: async () => {
      await cdp.send('Page.stopScreencast').catch(() => undefined);
      await cdp.detach().catch(() => undefined);
    }
  };
}

/** A screencast frame's pixels. */
async function pixelsOf(png: string): Promise<Pixels> {
  const { default: sharp } = await import('sharp');
  const { data, info } = await sharp(Buffer.from(png, 'base64')).raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, channels: info.channels, data };
}

export const outlineScroll: Scenario = {
  name: 'outlineScroll',
  after: 'open',
  description:
    'With the home hero selected, scroll the home page down and back with the wheel, and read off the frames Chromium drew how far the selection outline is from the hero while the page moves.',
  async run(ctx) {
    const { win, fixture } = ctx;
    const before = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
    expect(before, 'no project is open');
    const shownHeading = findHeading(before.state.pages[fixture.homePageId], fixture.heroId)?.heading ?? fixture.heading;
    const frame = preview(win);
    // Not timed: the hero selected by a click on it, from nothing selected, as the selection toolbar shows.
    await settledAgain(ctx);
    await undisturbed(ctx, 'selecting the hero', async () => {
      for (let i = 0; i < 4 && (await heroChip(win).count()); i++) await win.keyboard.press('Escape');
      await frame.getByRole('heading', { name: shownHeading, exact: true, level: 1 }).first().click({ timeout: 15_000 });
      await heroChip(win).waitFor({ timeout: 15_000 });
    });
    const box = await win.locator('.frame-box iframe').boundingBox();
    expect(box, 'the preview frame has no box');
    const view = await frame.locator('html').evaluate(() => {
      const g = globalThis as unknown as { innerWidth: number; innerHeight: number };
      return { width: g.innerWidth, height: g.innerHeight };
    });
    const z = box.width / view.width;
    const editor = await win.evaluate(() => {
      const g = globalThis as unknown as { innerHeight: number; devicePixelRatio: number };
      return { height: g.innerHeight, dpr: g.devicePixelRatio };
    });
    const shownHeight = Math.min(box.height, editor.height - box.y);
    // The pointer rests over the page a third of the way across, as `canvas`' does: clear of the selection's spacing
    // handle and Add button, which take the wheel when they pass under it.
    await win.mouse.move(box.x + box.width * 0.3, box.y + shownHeight / 2);
    const periodMs = await framePeriod(win);
    expect(Number.isFinite(periodMs) && periodMs > 0, 'the editor drew no frames at rest');
    await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
    await settledAgain(ctx);
    await ctx.mark('scenario.start', { scenario: 'outlineScroll', periodMs });

    const travel = OUTLINE_SCROLL_STEPS * OUTLINE_SCROLL_STEP;
    let heroBox: { x: number; y: number; width: number; height: number } | null = null;
    await undisturbed(ctx, 'the scroll', async (attempt) => {
      // From the page's top every time: a page loaded again can come back where it was scrolled to.
      await frame
        .locator('html')
        .evaluate(() => (globalThis as unknown as { scrollTo(o: object): void }).scrollTo({ top: 0, behavior: 'instant' }));
      expect((await settledScroll(frame)) === 0, 'the page would not go back to its top before the scroll');
      // The hero's box as the page lays it out, and the markers put in the page below its bottom edge.
      const hero = await frame.locator('html').evaluate(
        (_html, a) => {
          type Rect = { x: number; y: number; width: number; height: number; top: number; bottom: number };
          type El = {
            getBoundingClientRect(): Rect;
            style: { cssText: string; top: string };
            appendChild(c: El): void;
            remove(): void;
            id: string;
            firstElementChild: El | null;
            children: Iterable<El>;
          };
          const g = globalThis as unknown as {
            innerWidth: number;
            scrollX: number;
            scrollY: number;
            getComputedStyle(e: El): { display: string };
            document: {
              querySelectorAll(s: string): Iterable<El>;
              getElementById(id: string): El | null;
              createElement(t: string): El;
              documentElement: El;
            };
          };
          const d = g.document;
          // As the bridge measures what it outlines (rectOf): an element laid out as its children is their box. A
          // loop, not a named helper: the scripts' compiler wraps those in a function the page does not have.
          const found = [...d.querySelectorAll(`[data-so-node="${a.id}"]`)]
            .map((e) => {
              const b = { x: Infinity, y: Infinity, right: -Infinity, bottom: -Infinity };
              for (const stack = [e]; stack.length;) {
                const c = stack.pop()!;
                if (g.getComputedStyle(c).display === 'contents') {
                  stack.push(...c.children);
                  continue;
                }
                const r = c.getBoundingClientRect();
                if (!r.width && !r.height) continue;
                b.x = Math.min(b.x, r.x);
                b.y = Math.min(b.y, r.y);
                b.right = Math.max(b.right, r.x + r.width);
                b.bottom = Math.max(b.bottom, r.y + r.height);
              }
              return b;
            })
            .find((b) => b.bottom > b.y);
          if (!found) return null;
          const r = { x: found.x, y: found.y, width: found.right - found.x, height: found.bottom - found.y, bottom: found.bottom };
          d.getElementById(a.host)?.remove();
          const host = d.createElement('div');
          host.id = a.host;
          host.style.cssText =
            'all: initial; position: absolute; left: 0; top: 0; width: 0; height: 0; z-index: 2147483647; pointer-events: none;';
          for (const m of a.markers) {
            const mark = d.createElement('div');
            mark.style.cssText = `all: initial; position: absolute; left: ${m.x * g.innerWidth - 4 + g.scrollX}px; top: ${r.bottom + m.below + g.scrollY}px; width: 8px; height: 30px; background: rgb(255, 0, 255);`;
            host.appendChild(mark);
          }
          d.documentElement.appendChild(host);
          // Placed against the page's own top, wherever its containing block is.
          const first = host.firstElementChild!.getBoundingClientRect();
          host.style.top = `${r.bottom - first.top}px`;
          return r;
        },
        { id: fixture.heroId, host: MARKERS_ID, markers: OUTLINE_MARKERS }
      );
      expect(hero, `the ${HERO_NAME} has no box in the page`);
      heroBox = hero;
      try {
        // The hero's bottom edge stays in view the whole way, with the markers below it.
        const edge = hero.bottom * z;
        expect(
          edge - travel >= 12 && edge + (Math.max(...OUTLINE_MARKERS.map((m) => m.below)) + 30) * z <= shownHeight,
          `the ${HERO_NAME}'s bottom edge, ${Math.round(edge)}px down the frame, does not stay in view through a ${travel}px scroll`
        );
        const inHero = (share: number) => hero.x <= share * view.width && share * view.width <= hero.x + hero.width;
        expect(
          inHero(OUTLINE_COLUMN) && OUTLINE_MARKERS.every((m) => inHero(m.x)),
          `the ${HERO_NAME} does not span the columns the outline and markers are read in`
        );
        const geo: ReadingGeometry = {
          dpr: editor.dpr,
          outlineX: box.x + OUTLINE_COLUMN * box.width,
          markers: OUTLINE_MARKERS.map((m) => ({ x: box.x + m.x * box.width, below: m.below * z })),
          top: box.y,
          bottom: box.y + shownHeight
        };
        const cast = await screencast(win);
        let readings: FrameReading[];
        try {
          // A frame at rest first: the screencast sends one at once, then one for each frame drawn.
          for (const until = Date.now() + 5000; !cast.shots.length; await sleep(20))
            expect(Date.now() < until, 'the screencast sent no frame');
          await sleep(300);
          const from = cast.shots.length - 1;
          await ctx.mark('outlineScroll.window', { scenario: 'outlineScroll', edge: 'start', attempt });
          for (let i = 0; i < OUTLINE_SCROLL_STEPS; i++) {
            await input(win.mouse.wheel(0, OUTLINE_SCROLL_STEP), 'a wheel notch');
            await sleep(STEP_MS);
          }
          const down = await settledScroll(frame);
          for (let i = 0; i < OUTLINE_SCROLL_STEPS; i++) {
            await input(win.mouse.wheel(0, -OUTLINE_SCROLL_STEP), 'a wheel notch');
            await sleep(STEP_MS);
          }
          const up = await settledScroll(frame);
          // An outline still catching up once the page stopped is in the window.
          await sleep(500);
          await ctx.mark('outlineScroll.window', { scenario: 'outlineScroll', edge: 'end', attempt });
          const pageTravel = travel / z;
          expect(
            down >= pageTravel * 0.75,
            `the wheel scrolled the page from its top to ${down}px, short of the ${Math.round(pageTravel)}px its notches go`
          );
          expect(down - up >= pageTravel * 0.75, `the wheel brought the page back from ${down}px only to ${up}px`);
          // In the order drawn, which the screencast's delivery need not keep.
          const shots = cast.shots.slice(from).sort((a, b) => a.t - b.t);
          readings = [];
          for (const s of shots) readings.push(readFrame(await pixelsOf(s.data), geo, s.t));
        } finally {
          await cast.stop();
        }
        const read = summarizeOffsets(readings, periodMs);
        // Every frame shows the outline and the hero's edge: an outline hidden while the page moves trails nothing,
        // and is not an outline that kept up.
        expect(
          read.unread === 0,
          `in ${read.unread} of the ${read.frames} frames drawn the outline or the ${HERO_NAME}'s edge could not be found`
        );
        expect(read.moving >= 10, `only ${read.moving} of the ${read.frames} frames drawn showed the page moving`);
        expect(
          Math.abs(read.restBefore) <= ATTACHED_PX,
          `before the scroll the outline is ${read.restBefore.toFixed(1)}px from the ${HERO_NAME}'s edge`
        );
        expect(
          Math.abs(read.restAfter) <= ATTACHED_PX,
          `once the scroll stopped the outline is ${read.restAfter.toFixed(1)}px from the ${HERO_NAME}'s edge`
        );
        await ctx.mark('outlineScroll.read', { scenario: 'outlineScroll', edge: 'read', attempt, ...read });
      } finally {
        await frame
          .locator('html')
          .evaluate(
            (_html, id) =>
              (globalThis as unknown as { document: { getElementById(id: string): { remove(): void } | null } }).document
                .getElementById(id)
                ?.remove(),
            MARKERS_ID
          )
          .catch(() => undefined);
      }
    });
    // At rest the selection's outline, Add buttons and spacing handles are where they were: on the hero.
    expect(await heroChip(win).count(), `the ${HERO_NAME} is no longer selected after the scroll`);
    const selected = await win.locator('.ov-selected').first().boundingBox();
    expect(
      selected && heroBox && outlines(selected, [heroBox], box, z),
      `the selection’s outline (${JSON.stringify(selected)}) is not on the ${HERO_NAME} (${JSON.stringify(heroBox)}) after the scroll`
    );
    expect(await win.locator('[data-testid="canvas-add"]').count(), 'the selection has no Add buttons after the scroll');
    await ctx.mark('scenario.end', { scenario: 'outlineScroll' });
    await ctx.waitTrace(
      (t) =>
        !!t.first('scenario.end', forScenario('outlineScroll', 'renderer')) &&
        !!t.first('scenario.end', forScenario('outlineScroll', 'main'))
    );
  },
  measure(trace) {
    const m = new Collector();
    const begin = m.need('scenario.start (renderer)', trace.first('scenario.start', forScenario('outlineScroll', 'renderer')));
    const period = begin?.attrs?.periodMs;
    if (typeof period === 'number') m.ms('outlineScroll.framePeriodMs', period);
    else m.need('scenario.start (renderer, with the frame period)', undefined);
    // The last attempt: any before it had a reload during it, and was done again.
    const starts = trace.all('outlineScroll.window', atOutline('start'));
    const attempt = Math.max(...starts.map((r) => (typeof r.attrs?.attempt === 'number' ? r.attrs.attempt : 0)));
    const start = m.need(
      'outlineScroll.window start',
      starts.find((r) => r.attrs?.attempt === attempt)
    );
    const end = m.need('outlineScroll.window end', start && trace.first('outlineScroll.window', atOutline('end', attempt)));
    const read = m.need('outlineScroll.read', start && trace.first('outlineScroll.read', atOutline('read', attempt)));
    if (start && end) {
      const gained = (name: string) => counter(end, name) - counter(start, name);
      m.since('outlineScroll.ms', start, end);
      m.count('outlineScroll.rectReports', gained('canvas.rectReports'));
      m.count('outlineScroll.canvasRenders', gained('canvas.renders'));
      commits(m, trace, 'outlineScroll.rendererCommits', start, end);
    }
    const a = read?.attrs;
    if (a) {
      const num = (k: string) => (typeof a[k] === 'number' ? (a[k] as number) : NaN);
      m.px('outlineScroll.offsetPx', num('offsetPx'));
      m.ms('outlineScroll.lagMs', num('lagFrames') * (typeof period === 'number' ? period : NaN));
      m.px('outlineScroll.speedPx', num('speedPx'));
      m.px('outlineScroll.restAfterPx', num('restAfter'));
      m.count('outlineScroll.trailingFrames', num('trailing'));
      m.count('outlineScroll.movingFrames', num('moving'));
      m.count('outlineScroll.frames', num('frames'));
    }
    return m;
  }
};

// ---------------------------------------------------------------------------
// import
// ---------------------------------------------------------------------------

/** The widths of the smaller copies a picture is given (src/main/project/image-variants.ts VARIANT_WIDTHS). */
const COPY_WIDTHS = [160, 480, 800, 960, 1440];
/** The longest side of a web-sized copy (src/main/project/media-client.ts WEB_EDGE). */
const WEB_EDGE = 2560;
/** How long the import of the scenario's photos may take before the scenario stops waiting for it. */
const SCENARIO_IMPORT_MS = 240_000;

/** A library record as the scenario reads it from the snapshot. */
type ImportedRecord = {
  id: string;
  name: string;
  file: string;
  mime: string;
  kind: string;
  width?: number;
  height?: number;
  variants?: Array<{ width: number; file: string }>;
};

/**
 * The copies a web-sized copy of `w` × `h` is given: JPEG at each smaller width, WebP at those and its full width, and
 * AVIF the same as WebP or none (when its set is not the smaller), by file extension.
 */
export function expectedCopies(w: number): { jpg: number[]; webp: number[]; avif: number[] } {
  const smaller = COPY_WIDTHS.filter((x) => x < w * 0.9);
  return { jpg: smaller, webp: [...smaller, w], avif: [...smaller, w] };
}

/** What is wrong with an imported record's copies, or null: each format's widths, as expectedCopies says. */
export function copiesProblem(rec: ImportedRecord): string | null {
  const want = expectedCopies(rec.width ?? 0);
  const got: Record<string, number[]> = { jpg: [], webp: [], avif: [] };
  for (const v of rec.variants ?? []) {
    const ext = v.file.split('.').pop() ?? '';
    if (!(ext in got)) return `a copy in another format (${v.file})`;
    got[ext].push(v.width);
  }
  for (const ext of ['jpg', 'webp'] as const)
    if (got[ext].join(',') !== want[ext].join(','))
      return `${ext} copies at ${got[ext].join(', ') || 'no widths'}, not ${want[ext].join(', ')}`;
  if (got.avif.length && got.avif.join(',') !== want.avif.join(','))
    return `AVIF copies at ${got.avif.join(', ')}, not ${want.avif.join(', ')} or none`;
  return null;
}

/**
 * How the scenario's photos are added: as the review offers them, each stored as a web-sized copy (`web`); with every
 * web-sized copy unticked, so each 12-megapixel original is kept and its copies are made from it (`originals`); or
 * as HEIC photos (scripts/perf/photos.ts scenarioHeicPhotos), each converted through the system's decoder (`heic`).
 */
export type PhotoImportMode = 'web' | 'originals' | 'heic';

/** Each mode's scenario name, which its metrics are named after. */
const PHOTO_IMPORT_NAMES: Record<PhotoImportMode, string> = { web: 'import', originals: 'importOriginals', heic: 'importHeic' };

/** The width and height a photo of the scenario is stored at, as its record says: upright, web-sized or as it is. */
export function storedPhotoSize(mode: PhotoImportMode, turned: boolean): [number, number] {
  const [w, h] = mode === 'originals' ? [PHOTO_WIDTH, PHOTO_HEIGHT] : [WEB_EDGE, Math.round((WEB_EDGE * PHOTO_HEIGHT) / PHOTO_WIDTH)];
  return turned ? [h, w] : [w, h];
}

/**
 * Add the scenario's 20 photos of 12 megapixels (scripts/perf/photos.ts) in Assets, as a person does: Add images, the
 * chooser answered through the driver, and the import review confirmed as it opens (`mode` says what it is confirmed
 * with); until every photo is in the library with all its copies.
 */
function photoImport(mode: PhotoImportMode): Scenario {
  const name = PHOTO_IMPORT_NAMES[mode];
  const description = {
    web: 'Add 20 photos of 12 megapixels in Assets, confirming the import review as it opens, until each is in the library with every copy.',
    originals:
      'Add 20 photos of 12 megapixels in Assets, unticking every web-sized copy in the import review so each original is kept, until each is in the library with every copy.',
    heic: 'Add 20 HEIC photos of 12 megapixels in Assets, confirming the import review that converts them, until each is in the library with every copy.'
  }[mode];
  return {
    name,
    after: 'open',
    description,
    async run(ctx) {
      const { win, app } = ctx;
      // Drawn (and for HEIC, converted) once per machine, before anything is timed.
      const photos = mode === 'heic' ? await scenarioHeicPhotos() : await scenarioPhotos();
      const sources =
        mode === 'originals'
          ? new Map(photos.files.map((f) => [f.split('/').pop()!, createHash('sha256').update(readFileSync(f)).digest('hex')]))
          : null;
      const before = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
      expect(before, 'no project is open');
      const had = new Set(Object.keys(before.state.assets.assets));
      // Not timed: the Assets view shown, on its images.
      const rail = win.locator('.rail [data-rail="assets"]');
      if ((await rail.getAttribute('aria-pressed')) !== 'true') await rail.click();
      // Back to the grid when an image's details are open (an import before this one opens the first image it added).
      const back = win.locator('#editor-sidebar .asset-detail .asset-back');
      if (await back.count()) await back.first().click();
      // The panel's own button, or the empty library's when it has no images yet.
      const add = win
        .locator('#editor-sidebar')
        .getByRole('button', { name: /Add images/ })
        .first();
      await add.waitFor({ timeout: 15_000 });
      expect(await add.isEnabled(), 'Add images is not enabled');
      const answer: DesktopCall = {
        op: 'setAnswers',
        answers: [{ dialog: 'open', selection: 'files', paths: photos.files }],
        request: null
      };
      const set = (await app.evaluate(desktopInMain, answer)) as { error?: string };
      if (set.error) throw new Error(`The file chooser could not be answered: ${set.error}`);
      // Showing the view saves the workspace 300 ms later: that lands before the import starts, not in it.
      await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
      await ctx.mark('scenario.start', { scenario: name, photos: photos.hash });
      await add.click();
      // The review opens for photos this large: each JPEG offered a web-sized copy and checked for one, each HEIC to convert.
      const confirm = win.getByTestId('import-review-add');
      await confirm.waitFor({ timeout: 60_000 });
      expect(
        (await confirm.innerText()).trim() === `Add ${PHOTO_COUNT} files to Assets`,
        `the import review offers “${(await confirm.innerText()).trim()}”, not all ${PHOTO_COUNT} photos`
      );
      const copies = win.locator('.modal input[type="checkbox"]');
      if (mode === 'heic') {
        const converted = await win.locator('.modal [data-testid="import-review-row"].convert').count();
        expect(converted === PHOTO_COUNT, `the import review converts ${converted} photos, not ${PHOTO_COUNT}`);
        expect((await copies.count()) === 0, `the import review offers ${await copies.count()} web-sized copies of HEIC photos`);
      } else {
        expect(
          (await copies.count()) === PHOTO_COUNT,
          `the import review offers ${await copies.count()} web-sized copies, not ${PHOTO_COUNT}`
        );
        for (let i = 0; i < PHOTO_COUNT; i++)
          expect(await copies.nth(i).isChecked(), `the import review does not offer photo ${i + 1} as a web-sized copy`);
        // Each original kept: every web-sized copy unticked, as a person does one by one.
        if (mode === 'originals') {
          for (let i = 0; i < PHOTO_COUNT; i++) await copies.nth(i).uncheck();
          for (let i = 0; i < PHOTO_COUNT; i++)
            expect(!(await copies.nth(i).isChecked()), `photo ${i + 1} is still to be added as a web-sized copy`);
        }
      }
      await confirm.click();
      // Assets says what it added for a few seconds once the photos have landed, which can be before their copies are
      // made: it is watched for while they are.
      const told = win.getByText(`Added ${PHOTO_COUNT} images.`, { exact: false }).first();
      let toldSeen = false;
      // Until every photo is in the library with its copies.
      const deadline = Date.now() + SCENARIO_IMPORT_MS;
      let added: ImportedRecord[] = [];
      let revision = before.revision;
      while (Date.now() < deadline) {
        const snap = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
        added = Object.values((snap?.state.assets.assets ?? {}) as Record<string, ImportedRecord>).filter((a) => !had.has(a.id));
        revision = snap?.revision ?? revision;
        if (!toldSeen) toldSeen = (await told.count()) > 0;
        if (added.length >= PHOTO_COUNT && added.every((a) => !copiesProblem(a))) break;
        await sleep(50);
      }
      expect(added.length === PHOTO_COUNT, `${added.length} of the ${PHOTO_COUNT} photos reached the library`);
      for (const a of added) {
        const problem = copiesProblem(a);
        expect(!problem, `${a.name} has ${problem}`);
      }
      const variants = added.reduce((n, a) => n + (a.variants?.length ?? 0), 0);
      await ctx.mark('import.done', { scenario: name, revision, images: added.length, variants });
      if (!toldSeen) await told.waitFor({ timeout: 15_000 });
      // Each photo named for its file, upright, at the size it is stored at: its web-sized copy, or the original as it was.
      const sharp = (await import('sharp')).default;
      const byName = new Map(added.map((a) => [a.name, a]));
      for (let i = 1; i <= PHOTO_COUNT; i++) {
        const spec = photoSpec(i);
        const named = spec.name.replace(/\.jpg$/, '').replace(/[-_]+/g, ' ');
        const rec = byName.get(named);
        expect(rec, `no image named “${named}” was added`);
        const [w, h] = storedPhotoSize(mode, spec.turned);
        expect(
          rec.kind === 'image' && rec.mime === 'image/jpeg' && rec.width === w && rec.height === h,
          `${named} was added as a ${rec.width} × ${rec.height} ${rec.mime}, not a ${w} × ${h} ${mode === 'originals' ? 'original' : 'web-sized'} JPEG`
        );
        // A kept original is the very file chosen; a web-sized copy is checked as its copies are.
        if (sources) {
          const at = join(ctx.projectDir, rec.file);
          expect(existsSync(at), `${rec.file} is not in the project`);
          expect(
            createHash('sha256').update(readFileSync(at)).digest('hex') === sources.get(spec.name),
            `${rec.file} is not the original ${spec.name}`
          );
        }
        // Every file on disk, each the size and format its record says.
        for (const f of [...(sources ? [] : [{ file: rec.file, width: w }]), ...(rec.variants ?? [])]) {
          const at = join(ctx.projectDir, f.file);
          expect(existsSync(at), `${f.file} is not in the project`);
          const meta = await sharp(at).metadata();
          const ext = f.file.split('.').pop();
          expect(
            meta.width === f.width && (meta.autoOrient?.width ?? meta.width) === f.width,
            `${f.file} is ${meta.width} wide, not ${f.width}`
          );
          expect({ jpg: 'jpeg', webp: 'webp', avif: 'heif' }[ext ?? ''] === meta.format, `${f.file} is ${meta.format}`);
          // Upright: a portrait photo's copies are portrait too.
          if (meta.height)
            expect(
              spec.turned ? meta.height > meta.width! : meta.height < meta.width!,
              `${f.file} is not turned the way the photo is shown`
            );
          // The modern copies carry the photo's credits, which an export cannot add to them.
          if (spec.credited && (ext === 'webp' || ext === 'avif'))
            expect(meta.exif?.includes('Ana Field'), `${f.file} does not carry the photo’s credits`);
        }
      }
      // Shown from the preview, as the canvas and Assets show them: each original and its smallest copy load.
      const snap = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
      const devUrl = snap?.runtime.state === 'ready' ? snap.runtime.url : null;
      expect(devUrl, 'the preview is not running');
      const urls = added.flatMap((a) => [a.file, a.variants![0].file].map((f) => `${devUrl}/${f.replace(/^static\//, '')}`));
      type Img = { naturalWidth: number; onload: (() => void) | null; onerror: (() => void) | null; src: string };
      const widths = await win.evaluate(
        (list) =>
          Promise.all(
            list.map(
              (src) =>
                new Promise<number>((resolve) => {
                  const img = new (globalThis as unknown as { Image: new () => Img }).Image();
                  img.onload = () => resolve(img.naturalWidth);
                  img.onerror = () => resolve(0);
                  img.src = src;
                })
            )
          ),
        urls
      );
      const unshown = widths.filter((x) => !x).length;
      expect(!unshown, `${unshown} of the ${urls.length} files the preview should serve did not load`);
      await sleep(ctx.settleMs);
      await ctx.mark('scenario.end', { scenario: name });
      await ctx.waitTrace(
        (t) => !!t.first('scenario.end', forScenario(name, 'renderer')) && !!t.first('scenario.end', forScenario(name, 'main'))
      );
    },
    measure(trace) {
      const m = new Collector();
      const p = name;
      const begin = m.need('scenario.start (renderer)', trace.first('scenario.start', forScenario(name, 'renderer')));
      const from = begin?.t ?? Infinity;
      const req = m.need('import.requested', trace.first('import.requested', inProc('renderer'), from));
      const at = req?.t ?? Infinity;
      const done = m.need('import.done', trace.first('import.done', forScenario(name, 'renderer'), at));
      const revision = typeof done?.attrs?.revision === 'number' ? done.attrs.revision : NaN;
      const shown = m.need(
        'renderer.commit (the import)',
        trace.first('renderer.commit', (r) => r.proc === 'renderer' && r.attrs?.revision === revision, at)
      );
      // The first commit to show any of the photos: with them all arriving together, the same one.
      const from0 = typeof req?.attrs?.revision === 'number' ? req.attrs.revision : NaN;
      const first = trace.first(
        'renderer.commit',
        (r) => r.proc === 'renderer' && typeof r.attrs?.revision === 'number' && r.attrs.revision > from0,
        at
      );
      m.span(`${p}.review`, m.need('controller.reviewImport', trace.first('controller.reviewImport', inProc('main'), from, at)));
      m.since(`${p}.total`, req, shown);
      m.since(`${p}.firstShown`, req, m.need('renderer.commit (the first photos)', first));
      const whole = m.need('controller.importAssets', trace.first('controller.importAssets', inProc('main'), at));
      m.span(`${p}.main`, whole);
      const until = whole?.t ?? -Infinity;
      const start = startOf(whole) ?? Infinity;
      // The change that adds the photos is the import's first; any after it (their copies, say) are counted.
      const applies = trace.all('session.apply', inProc('main'), start, until);
      m.span(`${p}.apply`, m.need('session.apply', applies[0]));
      m.count(`${p}.applies`, applies.length);
      // Every photo's own time in the main process, from reading it to its files written.
      const files = trace.all('import.file', inProc('main'), start, until);
      if (files.length !== PHOTO_COUNT) m.need(`import.file spans (${files.length} of ${PHOTO_COUNT})`, undefined);
      else m.ms(`${p}.image.ms`, median(files.map((f) => f.ms ?? NaN)));
      // What the media worker did: a web-sized copy and the copies of it, for each photo. The copies are the requests that
      // encode some (a picture only checked is no photo's copies). A kept original is given no web-sized copy by the
      // import, so in that mode none is the import's (the editor may weigh one for the original Assets opens).
      const asked = trace.all('media.request', inProc('main'), start, until);
      const num = (r: PerfRecord, k: string) => (typeof r.attrs?.[k] === 'number' ? (r.attrs[k] as number) : NaN);
      const kind = (k: string) => asked.filter((r) => r.attrs?.kind === k);
      const webs = mode === 'originals' ? 0 : PHOTO_COUNT;
      const web = webs ? kind('web') : [];
      const copies = kind('variants').filter((r) => num(r, 'encodes') > 0);
      if (web.length !== webs || copies.length !== PHOTO_COUNT)
        m.need(`media.request marks (${web.length} web-sized and ${copies.length} copies of ${PHOTO_COUNT} photos)`, undefined);
      else {
        const med = (list: PerfRecord[], k: string) => median(list.map((r) => num(r, k)));
        if (webs) {
          m.ms(`${p}.image.webMs`, med(web, 'ms'));
          m.ms(`${p}.image.webDecodeMs`, med(web, 'decodeMs'));
          m.ms(`${p}.image.webCopyMs`, med(web, 'webCopyMs'));
        }
        m.ms(`${p}.image.copiesMs`, med(copies, 'ms'));
        m.ms(`${p}.image.copiesDecodeMs`, med(copies, 'decodeMs'));
        for (const f of ['jpeg', 'webp', 'avif']) m.ms(`${p}.image.${f}Ms`, med(copies, `${f}Ms`));
      }
      m.count(`${p}.workerRequests`, asked.length);
      m.count(
        `${p}.decodes`,
        asked.reduce((n, r) => n + num(r, 'decodes'), 0)
      );
      m.count(
        `${p}.encodes`,
        asked.reduce((n, r) => n + num(r, 'encodes'), 0)
      );
      // Each worker's CPU from the first request it was given to the last it answered (requests that overlap share it),
      // and its peak memory; added up over the workers.
      const workers = new Map<unknown, { from: number; to: number; peak: number }>();
      for (const r of asked) {
        const w = workers.get(r.attrs?.worker) ?? { from: Infinity, to: -Infinity, peak: 0 };
        workers.set(r.attrs?.worker, {
          from: Math.min(w.from, num(r, 'cpuStart')),
          to: Math.max(w.to, num(r, 'cpuEnd')),
          peak: Math.max(w.peak, num(r, 'peakRss'))
        });
      }
      m.ms(
        `${p}.workerCpuMs`,
        [...workers.values()].reduce((n, w) => n + (w.to - w.from), 0)
      );
      const peaks = new Map([...workers].map(([k, w]) => [k, w.peak]));
      m.count(`${p}.workers`, peaks.size);
      m.count(
        `${p}.workerPeakRss`,
        [...peaks.values()].reduce((n, v) => n + v, 0),
        'bytes'
      );
      m.count(`${p}.fileWrites`, delta(whole, 'fs.writes'));
      m.count(`${p}.durableWrites`, delta(whole, 'fs.durableWrites'));
      m.count(`${p}.fsyncs`, delta(whole, 'fs.fsyncs'));
      // What the editor was sent while the import ran: one snapshot per change it made.
      m.count(`${p}.snapshotsSent`, delta(whole, 'ipc.projectChanged.sends'));
      m.count(`${p}.snapshotBytes`, delta(whole, 'ipc.projectChanged.bytes'), 'bytes');
      if (done) {
        m.count(`${p}.images`, Number(done.attrs?.images));
        m.count(`${p}.variants`, Number(done.attrs?.variants));
      }
      m.ms(`${p}.mainStallMax`, stallMax(trace, req, shown));
      return m;
    }
  };
}

export const importPhotos = photoImport('web');
export const importOriginals = photoImport('originals');
export const importHeic = photoImport('heic');

// ---------------------------------------------------------------------------
// cmdk
// ---------------------------------------------------------------------------

/** What the command menu scenario types: a page's title, a dozen sections' names and words on many pages (#973). */
export const CMDK_QUERY = 'contact';
/** The time between two keys, as a quick typist leaves them. */
export const CMDK_KEY_GAP_MS = 100;

/** The command menu's rows, in order, as the listbox shows them: each option's id (which names its result) and text. */
async function menuRows(win: Page): Promise<string[]> {
  return win
    .locator('.cmdk-list [role="option"]')
    .evaluateAll((els) =>
      els.map(
        (el) =>
          `${(el as unknown as { id: string }).id.replace(/^.*?-(?=[a-z])/, '')} ${(el as unknown as { textContent: string | null }).textContent ?? ''}`
      )
    );
}

/** Contact has three sections. Home has enough matches to fill the menu's six slots before Show more. */
export function checkMenuResults(rows: readonly string[], query: typeof CMDK_QUERY | 'home'): void {
  const sections = rows.filter((r) => /^sec_3a(?!more)/.test(r));
  const words = rows.filter((r) => r.startsWith('find_3a') && !r.startsWith('find_3aall'));
  expect(
    rows.some((r) => r.startsWith('page_3a')),
    `typing “${query}” lists no page`
  );
  expect(words.length === 5, `typing “${query}” lists ${words.length} of the site’s words, not the 5 it previews`);
  if (query === 'home') {
    expect(sections.length >= 6, `typing “${query}” lists ${sections.length} sections, fewer than the 6 before Show more`);
  } else {
    const labels = ['Contact details', 'Page introduction', 'FAQ'];
    expect(
      sections.length === labels.length && labels.every((label) => sections.some((r) => r.endsWith(` ${label}Contact`))),
      `typing “${query}” did not list all of Contact's sections (${sections.join(', ')})`
    );
  }
}

/** The results mark for a search of `chars` characters, from `from` on. */
const resultsFor = (chars: number) => (r: PerfRecord) => r.proc === 'renderer' && r.attrs?.chars === chars;

export const cmdk: Scenario = {
  name: 'cmdk',
  after: 'open',
  description: `Open the command menu with its shortcut, type “${CMDK_QUERY}” a key at a time, and wait for the site’s words that match to be listed.`,
  async run(ctx) {
    const { win } = ctx;
    // Nothing else open, and the editor's own page taking keys (not the preview's frame).
    for (let i = 0; i < 3 && (await win.locator('.overlay-backdrop').count()); i++) await win.keyboard.press('Escape');
    await win.evaluate(() =>
      (globalThis as unknown as { document: { activeElement: { blur?(): void } | null } }).document.activeElement?.blur?.()
    );
    const periodMs = await framePeriod(win);
    expect(Number.isFinite(periodMs) && periodMs > 0, 'the editor drew no frames at rest');
    await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
    await ctx.mark('scenario.start', { scenario: 'cmdk' });
    await win.keyboard.press('ControlOrMeta+K');
    const input = win.getByRole('combobox', { name: 'Search pages, sections, content and commands' });
    await input.waitFor({ timeout: 15_000 });
    await ctx.waitTrace((t) => !!t.first('cmdk.painted', inProc('renderer'), forScenarioStart(t, 'cmdk')), 15_000);
    expect(
      await input.evaluate((el) => el === (globalThis as unknown as { document: { activeElement: unknown } }).document.activeElement),
      'the command menu’s search does not have the focus'
    );
    await sleep(500);
    await watchFrames(win);
    await ctx.mark('cmdk.typeStart', { scenario: 'cmdk' });
    for (const ch of CMDK_QUERY) {
      await win.keyboard.press(ch);
      await sleep(CMDK_KEY_GAP_MS);
    }
    // Until the results for the whole search are listed, then the frames' watch stops.
    await ctx.waitTrace(
      (t) => !!t.first('cmdk.results', resultsFor(CMDK_QUERY.length), t.first('cmdk.typeStart', inProc('renderer'))?.t ?? Infinity),
      15_000
    );
    await sleep(500);
    await ctx.mark('cmdk.typeEnd', { scenario: 'cmdk', ...(await framesSeen(win, periodMs)) });
    expect((await input.inputValue()) === CMDK_QUERY, `the search holds “${await input.inputValue()}”, not what was typed`);
    const typed = await menuRows(win);
    // The search finds a page, sections placed on the site and the site's words, each listed.
    checkMenuResults(typed, CMDK_QUERY);
    await ctx.mark('scenario.end', { scenario: 'cmdk' });
    await ctx.waitTrace(
      (t) => !!t.first('scenario.end', forScenario('cmdk', 'renderer')) && !!t.first('scenario.end', forScenario('cmdk', 'main'))
    );
    // Not timed: the same search entered at once lists the same rows in the same order, so what was typed a key at a
    // time was not left behind on an earlier search.
    // In a menu opened afresh, which holds no answer from before (#4298): listed once the project worker has searched the
    // site's content for it.
    await win.keyboard.press('Escape');
    await win.locator('.cmdk').waitFor({ state: 'detached', timeout: 15_000 });
    await win.keyboard.press('ControlOrMeta+K');
    await input.waitFor({ timeout: 15_000 });
    await input.fill(CMDK_QUERY);
    await win.locator('.cmdk-list[aria-busy="false"]').waitFor({ state: 'attached', timeout: 15_000 });
    await sleep(1000);
    const pasted = await menuRows(win);
    expect(
      JSON.stringify(pasted) === JSON.stringify(typed),
      `the search typed a key at a time lists ${typed.length} rows that differ from the ${pasted.length} the same search entered at once lists`
    );
    // Untimed, also exercise a search that fills every section slot on today's starter.
    await input.fill('home');
    await win
      .locator('.cmdk-list [role="option"][id*="-sec_3a"]:not([id*="-sec_3amore"])')
      .nth(5)
      .waitFor({ state: 'attached', timeout: 15_000 });
    await win.locator('.cmdk-list[aria-busy="false"]').waitFor({ state: 'attached', timeout: 15_000 });
    checkMenuResults(await menuRows(win), 'home');
    await win.keyboard.press('Escape');
    await win.locator('.cmdk').waitFor({ state: 'detached', timeout: 15_000 });
  },
  measure(trace) {
    const m = new Collector();
    const begin = m.need('scenario.start (renderer)', trace.first('scenario.start', forScenario('cmdk', 'renderer')));
    const end = m.need('scenario.end (renderer)', trace.first('scenario.end', forScenario('cmdk', 'renderer')));
    const from = begin?.t ?? Infinity;
    const req = m.need('cmdk.requested', trace.first('cmdk.requested', inProc('renderer'), from));
    m.since('cmdk.openMs', req, m.need('cmdk.shown', trace.first('cmdk.shown', inProc('renderer'), from)));
    m.since('cmdk.openPaintMs', req, m.need('cmdk.painted', trace.first('cmdk.painted', inProc('renderer'), from)));
    const typeStart = m.need('cmdk.typeStart', trace.first('cmdk.typeStart', inProc('renderer'), from));
    const typeEnd = m.need('cmdk.typeEnd', trace.first('cmdk.typeEnd', inProc('renderer'), from));
    if (!typeStart || !typeEnd || !end) return m;
    // One span per key, each the update it made with the React render and commit it set off.
    const keys = trace.all('cmdk.keystroke', inProc('renderer'), typeStart.t, typeEnd.t);
    if (keys.length !== CMDK_QUERY.length) m.need(`cmdk.keystroke (${keys.length} of the ${CMDK_QUERY.length} keys typed)`, undefined);
    else {
      m.count('cmdk.keystrokes', keys.length);
      m.ms('cmdk.keyMs', median(keys.map((k) => k.ms ?? NaN)));
      m.ms(
        'cmdk.keyMsTotal',
        keys.reduce((n, k) => n + (k.ms ?? NaN), 0)
      );
      // From each key to the commit that lists its search's results, which can come after the key's own.
      const waits = keys.map((k) => {
        const chars = k.attrs?.chars as number;
        const started = k.t - (k.ms ?? NaN);
        const shown = trace.first('cmdk.results', resultsFor(chars), started, typeEnd.t);
        return shown ? shown.t - started : NaN;
      });
      const listed = waits.filter((w) => Number.isFinite(w));
      if (!Number.isFinite(waits[waits.length - 1])) m.need('cmdk.results (a key whose search was never listed)', undefined);
      else {
        // A key typed before the site's content was searched for the one before it gives that search up (#4298): counted,
        // not timed.
        m.count('cmdk.supersededKeys', waits.length - listed.length);
        m.ms('cmdk.resultsMs', median(listed));
        m.ms('cmdk.lastResultsMs', waits[waits.length - 1]);
      }
    }
    const last = m.need(
      'cmdk.results (the whole search)',
      trace.all('cmdk.results', resultsFor(CMDK_QUERY.length), typeStart.t, typeEnd.t).at(-1)
    );
    if (last) {
      m.count('cmdk.rows', Number(last.attrs?.rows));
      m.count('cmdk.contentRows', Number(last.attrs?.content));
    }
    commits(m, trace, 'cmdk.typeCommits', typeStart, typeEnd);
    if (trackless(typeStart) || trackless(typeEnd)) m.need('cmdk.typeRenders (the editor did not count component renders)', undefined);
    else m.count('cmdk.typeRenders', counter(typeEnd, 'react.renders') - counter(typeStart, 'react.renders'));
    for (const k of ['frames', 'droppedFrames', 'longTasks'] as const) {
      const v = typeEnd.attrs?.[k];
      if (typeof v === 'number') m.count(`cmdk.type.${k}`, v);
      else m.need(`cmdk.type.${k} (the frame watch)`, undefined);
    }
    for (const k of ['longTaskMs', 'longestFrameMs'] as const) {
      const v = typeEnd.attrs?.[k];
      if (typeof v === 'number') m.ms(`cmdk.type.${k}`, v);
      else m.need(`cmdk.type.${k} (the frame watch)`, undefined);
    }
    return m;
  }
};

// ---------------------------------------------------------------------------
// posts
// ---------------------------------------------------------------------------

/** The posts `posts` needs: the large fixture's 500, in the Posts collection. */
export const POSTS_COUNT = 500;
const POSTS_COLLECTION = 'posts';
/** What the find is typed: words every fixture post's excerpt holds (“…post number N.”), narrowing to 12 and 120 to 129. */
export const POSTS_FIND = 'number 12';
/** What is typed at the end of the post open in the writer: fewer keys than its longest unsaved wait (3 s) takes. */
export const POSTS_TYPED = ' and a little more';
/** The time between two keys, as a quick typist leaves them (as `cmdk`). */
export const POSTS_KEY_GAP_MS = 100;
/** The post opened in the writer: the list's second row, newest first. */
const POSTS_WRITTEN = 'en_fx0499';
/** The windows `posts` measures, in order. */
export const POSTS_WINDOWS = ['edit', 'find', 'sort', 'type', 'save'] as const;

const POSTS_LIST = '#editor-sidebar .posts-panel [role="listbox"]';
const POSTS_ROWS = `${POSTS_LIST} [role="option"][data-post]`;
const POSTS_FIND_FIELD = '#editor-sidebar .posts-panel input[aria-label^="Find "]';
const postBody = (win: Page) => win.locator('.post-writer .post-body[contenteditable="true"]');
type PostsDom = {
  document: { activeElement: unknown; querySelectorAll(s: string): ArrayLike<{ getAttribute(n: string): string | null }> };
};

/** What the Posts list shows: each row it draws (those near its view, and the rows it keeps, #4302) by post, with its
 *  place in the list and the list's size as the row says them, and whether it is in the list's view. In-page code with
 *  no named functions in it (tsx would wrap them in a helper the page does not have). */
type PostsListed = Array<{ id: string; pos: number; size: number; shown: boolean }>;
const listedPosts = (win: Page): Promise<PostsListed> =>
  win.locator(POSTS_ROWS).evaluateAll((els) =>
    els.map((el) => {
      type Box = { top: number; bottom: number; height: number };
      const row = el as unknown as {
        getAttribute(n: string): string | null;
        getBoundingClientRect(): Box;
        closest(s: string): { getBoundingClientRect(): Box } | null;
      };
      const view = row.closest('.panel-body')?.getBoundingClientRect();
      const r = row.getBoundingClientRect();
      return {
        id: row.getAttribute('data-post') ?? '',
        pos: Number(row.getAttribute('aria-posinset')),
        size: Number(row.getAttribute('aria-setsize')),
        shown: !!view && r.height > 0 && r.bottom > view.top && r.top < view.bottom
      };
    })
  );
/** Whether the list holds `want`, in order: as many posts, every row it draws the post at its place, and some in view. */
const listsPosts = (listed: PostsListed, want: readonly string[]) =>
  listed.some((r) => r.shown) && listed.every((r) => r.size === want.length && want[r.pos - 1] === r.id);
/** The rows a list draws, for a message: the first few posts and their places. */
const listedText = (listed: PostsListed) =>
  `${listed[0]?.size ?? 0} posts, drawn ${listed
    .slice(0, 3)
    .map((r) => `${r.id} at ${r.pos}`)
    .join(', ')}…`;

/** Until the Posts list holds `want`: as many posts, every row it draws the post at its place. */
const listedUntil = (win: Page, want: readonly string[]) =>
  win.waitForFunction(
    ([sel, want]) => {
      const rows = (globalThis as unknown as PostsDom).document.querySelectorAll(sel);
      if (!rows.length) return false;
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (r.getAttribute('aria-setsize') !== String(want.length)) return false;
        if (want[Number(r.getAttribute('aria-posinset')) - 1] !== r.getAttribute('data-post')) return false;
      }
      return true;
    },
    [POSTS_ROWS, want] as const,
    { timeout: 15_000 }
  );

/** The fixture's posts whose excerpt (“The benchmark's post number N.”) holds `find`, newest (highest N) first. */
export function postsFound(count: number, find: string): string[] {
  const out: string[] = [];
  for (let i = count; i >= 1; i--) if (`the benchmark's post number ${i}.`.includes(find)) out.push(`en_fx${String(i).padStart(4, '0')}`);
  return out;
}

const atPosts =
  (window: string, edge: 'start' | 'end') =>
  (r: PerfRecord): boolean =>
    r.proc === 'renderer' && r.attrs?.scenario === 'posts' && r.attrs?.window === window && r.attrs?.edge === edge;

/** Whether the element `el` has the focus in the editor's page. */
const focused = (el: unknown) => el === (globalThis as unknown as PostsDom).document.activeElement;

/** A sort chosen from the list's options menu, by its label. */
async function sortPostsBy(win: Page, label: string) {
  await win.getByTestId(`collection-options-${POSTS_COLLECTION}`).click();
  const item = win
    .getByRole('menuitemradio', { name: label, exact: true })
    .or(win.getByRole('menuitemcheckbox', { name: label, exact: true }))
    .or(win.getByRole('menuitem', { name: label, exact: true }))
    .first();
  await item.waitFor({ timeout: 15_000 });
  return item;
}

export const posts: Scenario = {
  name: 'posts',
  after: 'open',
  description: `With the Posts list of the large fixture's ${POSTS_COUNT} posts shown: an edit on the canvas, “${POSTS_FIND}” typed into its find a key at a time, the list sorted by title, then a post opened in the writer and “${POSTS_TYPED.trim()}” typed into its text a key at a time and saved. Run it on large.`,
  async run(ctx) {
    const { win } = ctx;
    const snap = () => win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
    const first = await snap();
    expect(first, 'no project is open');
    const have = Object.hasOwn(first.state.collections, POSTS_COLLECTION)
      ? Object.keys(first.state.collections[POSTS_COLLECTION].entries).length
      : 0;
    expect(have === POSTS_COUNT, `the fixture has ${have} posts, not the ${POSTS_COUNT} this scenario measures: run it on large`);
    const newest = Array.from({ length: POSTS_COUNT }, (_, i) => `en_fx${String(POSTS_COUNT - i).padStart(4, '0')}`);
    for (let i = 0; i < 3 && (await win.locator('.overlay-backdrop').count()); i++) await win.keyboard.press('Escape');
    await settledAgain(ctx);
    const periodMs = await framePeriod(win);
    expect(Number.isFinite(periodMs) && periodMs > 0, 'the editor drew no frames at rest');
    // Not timed: the Posts list shown, with every post listed newest first.
    await win.locator('.rail [data-rail="posts"]').click();
    // Content lists the posts in the centre. Open a post to get the list beside the writer (#5910).
    await win.locator('.entry-list [data-entry] .entry-list-title').first().click();
    await writerTitle(win).waitFor({ timeout: 15_000 });
    await win.locator(POSTS_ROWS).first().waitFor({ timeout: 15_000 });
    const listed = await listedPosts(win);
    expect(listsPosts(listed, newest), `the Posts list holds ${listedText(listed)}, not the ${POSTS_COUNT} posts newest first`);
    const cdp = await win.context().newCDPSession(win);
    try {
      await cdp.send('Performance.enable', { timeDomain: 'threadTicks' });
      const work = () => pageWork((method) => cdp.send(method));
      const edge = async (window: string, at: 'start' | 'end', attrs: PerfAttrs = {}) => {
        if (at === 'start') await watchFrames(win);
        const frames = at === 'end' ? await framesSeen(win, periodMs) : {};
        await ctx.mark('posts.window', { scenario: 'posts', window, edge: at, ...frames, ...(await work()), ...attrs });
      };
      await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
      await ctx.mark('scenario.start', { scenario: 'posts', rows: await win.locator(POSTS_ROWS).count() });

      // An edit on the canvas with the list shown: the project the editor receives is drawn again.
      const before = (await snap())!;
      const heading = `Posts heading ${ctx.iteration}`;
      await edge('edit', 'start');
      const refused = await win.evaluate(
        async ([pageId, nodeId, text]) => {
          const r = await (globalThis as unknown as EditorPage).builder.project.apply(
            { operations: [{ type: 'instance.setProp', owner: { kind: 'page', id: pageId }, nodeId, prop: 'heading', value: text }] },
            { label: 'Benchmark edit' }
          );
          return r.ok ? null : (r.error?.message ?? 'no reason given');
        },
        [ctx.fixture.homePageId, ctx.fixture.heroId, heading] as const
      );
      expect(refused === null, `the edit was refused: ${refused}`);
      const target = before.revision + 1;
      await ctx.waitTrace((t) => !!t.first('canvas.revisionApplied', atRevision(target)), 30_000);
      await sleep(ctx.settleMs);
      await edge('edit', 'end', { revision: target });
      expect(
        findHeading((await snap())!.state.pages[ctx.fixture.homePageId], ctx.fixture.heroId)?.heading === heading,
        'the project does not hold the edit made with the list shown'
      );
      expect(listsPosts(await listedPosts(win), newest), 'the Posts list changed with an edit on the canvas');

      // The find typed a key at a time, until the list holds what it finds.
      const find = win.locator(POSTS_FIND_FIELD).first();
      await find.click();
      await sleep(500);
      await edge('find', 'start');
      const findFrom = (await ctx.waitTrace(() => true, 0)).first('posts.window', atPosts('find', 'start'))?.t ?? 0;
      for (const ch of POSTS_FIND) {
        await win.keyboard.type(ch);
        await sleep(POSTS_KEY_GAP_MS);
      }
      await ctx.waitTrace(
        (t) => !!t.first('posts.listed', (r) => r.proc === 'renderer' && r.attrs?.chars === POSTS_FIND.length, findFrom),
        15_000
      );
      await sleep(500);
      await edge('find', 'end');
      expect((await find.inputValue()) === POSTS_FIND, `the find holds “${await find.inputValue()}”, not what was typed`);
      expect(await find.evaluate(focused), 'the find lost the focus while typing');
      const want = postsFound(POSTS_COUNT, POSTS_FIND);
      const typedRows = await listedPosts(win);
      expect(
        listsPosts(typedRows, want),
        `typing “${POSTS_FIND}” lists ${listedText(typedRows)}, not the ${want.length} posts that hold it`
      );
      // Not timed: the same find entered at once lists the same rows; then the find is cleared.
      await find.fill('');
      await find.fill(POSTS_FIND);
      await sleep(500);
      expect(
        listsPosts(await listedPosts(win), want),
        'the find typed a key at a time lists other rows than the same find entered at once'
      );
      await find.fill('');
      await listedUntil(win, newest);
      await win.evaluate(() =>
        (globalThis as unknown as { document: { activeElement: { blur?(): void } | null } }).document.activeElement?.blur?.()
      );

      // Sorted by title from the list's options, until the list is in that order.
      const byTitle = await sortPostsBy(win, 'Title');
      await sleep(500);
      const oldest = [...newest].reverse();
      await edge('sort', 'start');
      await byTitle.click();
      await listedUntil(win, oldest);
      await sleep(500);
      await edge('sort', 'end');
      expect(listsPosts(await listedPosts(win), oldest), 'sorted by title, the list is not in its posts’ title order');
      // Not timed: back to newest first.
      await (await sortPostsBy(win, 'Newest first')).click();
      await listedUntil(win, newest);

      // A post opened in the writer from the list (untimed), its text typed at its end a key at a time, then saved.
      await win.locator(`${POSTS_LIST} [data-post="${POSTS_WRITTEN}"]`).click();
      await win.locator('.post-writer-holder').waitFor({ state: 'visible', timeout: 15_000 });
      const body = postBody(win);
      await body.waitFor({ timeout: 15_000 });
      await body.locator('p').last().click();
      // The caret at the very end of the text, however its last line wraps.
      await body.evaluate((el) => {
        type Sel = { removeAllRanges(): void; addRange(r: unknown): void };
        const g = globalThis as unknown as {
          document: { createRange(): { selectNodeContents(n: unknown): void; collapse(start: boolean): void } };
          getSelection(): Sel;
        };
        const range = g.document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        const sel = g.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      });
      await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
      const unsaved = (await snap())!;
      await edge('type', 'start');
      for (const ch of POSTS_TYPED) {
        await win.keyboard.type(ch);
        await sleep(POSTS_KEY_GAP_MS);
      }
      // Ended before the pause that saves it: what typing costs, then what its save costs.
      await edge('type', 'end');
      expect((await snap())!.revision === unsaved.revision, 'the typing was saved before its pause');
      await edge('save', 'start');
      const typedText = ((await body.textContent()) ?? '').replace(/\s+/g, ' ');
      expect(typedText.endsWith(`generate.${POSTS_TYPED}`), `the post’s text ends “${typedText.slice(-40)}”, not with what was typed`);
      expect(await body.evaluate(focused), 'the post’s text lost the focus while typing');
      await win.waitForFunction(
        async ([id, rev]) => {
          const s = await (globalThis as unknown as EditorPage).builder.project.snapshot();
          return !!s && s.revision > rev && JSON.stringify(s.state.collections.posts?.entries[id]?.body ?? '').includes('a little more');
        },
        [POSTS_WRITTEN, unsaved.revision] as const,
        { timeout: 15_000, polling: 50 }
      );
      await sleep(ctx.settleMs);
      const saved = (await snap())!;
      await edge('save', 'end', { revisions: saved.revision - unsaved.revision });
      expect(saved.revision === unsaved.revision + 1, `the typing was saved in ${saved.revision - unsaved.revision} changes, not one`);
      expect(listsPosts(await listedPosts(win), newest), 'the Posts list changed with the post’s text saved');
      await ctx.mark('scenario.end', { scenario: 'posts' });
      await ctx.waitTrace(
        (t) => !!t.first('scenario.end', forScenario('posts', 'renderer')) && !!t.first('scenario.end', forScenario('posts', 'main'))
      );
    } finally {
      await cdp.detach().catch(() => undefined);
    }
  },
  measure(trace) {
    const m = new Collector();
    const begin = m.need('scenario.start (renderer)', trace.first('scenario.start', forScenario('posts', 'renderer')));
    if (begin) m.count('posts.rows', Number(begin.attrs?.rows));
    const gained = (from: PerfRecord, to: PerfRecord, name: string) => counter(to, name) - counter(from, name);
    let renders = 0;
    let rendersCounted = true;
    for (const w of POSTS_WINDOWS) {
      const start = m.need(`posts.window ${w} start`, trace.first('posts.window', atPosts(w, 'start')));
      const end = m.need(`posts.window ${w} end`, trace.first('posts.window', atPosts(w, 'end')));
      if (!start || !end) {
        rendersCounted = false;
        continue;
      }
      const q = `posts.${w}`;
      if (trackless(start) || trackless(end)) {
        m.need(`${q}.renders (the editor did not count component renders)`, undefined);
        rendersCounted = false;
      } else {
        const n = gained(start, end, 'react.renders');
        m.count(`${q}.renders`, n);
        renders += n;
      }
      commits(m, trace, `${q}.commits`, start, end);
      for (const panel of ['posts', 'postWriter'] as const) {
        if (end.c?.[`panel.${panel}.renders`] === undefined) continue;
        m.count(`${q}.${panel}Renders`, gained(start, end, `panel.${panel}.renders`));
        m.ms(`${q}.${panel}RenderMs`, gained(start, end, `panel.${panel}.renderMs`));
      }
      pageWorkMetrics(m, `${q}.page`, start, end);
      for (const k of ['droppedFrames', 'longTasks'] as const) {
        const v = end.attrs?.[k];
        if (typeof v === 'number') m.count(`${q}.${k}`, v);
        else m.need(`${q}.${k} (the frame watch)`, undefined);
      }
      for (const k of ['longTaskMs', 'longestFrameMs'] as const) {
        const v = end.attrs?.[k];
        if (typeof v === 'number') m.ms(`${q}.${k}`, v);
        else m.need(`${q}.${k} (the frame watch)`, undefined);
      }
      if (w === 'edit') {
        const revision = end.attrs?.revision as number;
        const received = m.need(
          'renderer.snapshotReceived (the edit)',
          trace.first('renderer.snapshotReceived', atRevision(revision), start.t, end.t)
        );
        m.since(
          'posts.edit.commitMs',
          received,
          m.need(
            'renderer.commit (the edit)',
            trace.first('renderer.commit', (r) => r.proc === 'renderer' && r.attrs?.revision === revision, received?.t ?? Infinity, end.t)
          )
        );
      }
      if (w === 'find' || w === 'type') {
        const name = w === 'find' ? 'posts.findKey' : 'post.keystroke';
        const typed = w === 'find' ? POSTS_FIND : POSTS_TYPED;
        const keys = trace.all(name, inProc('renderer'), start.t, end.t);
        if (keys.length !== typed.length) m.need(`${name} (${keys.length} of the ${typed.length} keys typed)`, undefined);
        else {
          m.count(`${q}.keystrokes`, keys.length);
          m.ms(`${q}.keyMs`, median(keys.map((k) => k.ms ?? NaN)));
          m.ms(
            `${q}.keyMsTotal`,
            keys.reduce((n, k) => n + (k.ms ?? NaN), 0)
          );
          if (w === 'find') {
            // From the last key to the commit listing what the whole find holds, which may come after the key's own.
            const last = keys[keys.length - 1];
            const lastStart = last.t - (last.ms ?? NaN);
            const shown = m.need(
              'posts.listed (the whole find)',
              trace.first('posts.listed', (r) => r.proc === 'renderer' && r.attrs?.chars === POSTS_FIND.length, lastStart, end.t)
            );
            if (shown) {
              m.ms('posts.find.lastResultsMs', shown.t - lastStart);
              m.count('posts.find.rowsFound', Number(shown.attrs?.rows));
            }
          }
        }
      }
      if (w === 'sort')
        m.since(
          'posts.sort.ms',
          start,
          m.need(
            'posts.listed (sorted by title)',
            trace.first('posts.listed', (r) => r.proc === 'renderer' && r.attrs?.sort === 'title', start.t, end.t)
          )
        );
      if (w === 'save') m.count('posts.save.revisions', Number(end.attrs?.revisions));
    }
    if (rendersCounted) m.count('posts.renders', renders);
    return m;
  }
};

// ---------------------------------------------------------------------------
// pageSwitch
// ---------------------------------------------------------------------------

/** How long the pointer rests on a page's row before clicking it, as a person's does. */
const PAGE_HOVER_MS = 300;

/** The switches `pageSwitch` makes: two pages each opened for the first time in this launch, then each again. */
const PAGE_SWITCHES = [
  { page: 0, kind: 'cold' },
  { page: 1, kind: 'cold' },
  { page: 0, kind: 'warm' },
  { page: 1, kind: 'warm' }
] as const;

/** The canvas reporting `route` ready to edit: not a component preview, not Preview mode. */
const pageReadyAt =
  (route: string) =>
  (r: PerfRecord): boolean =>
    r.proc === 'renderer' && r.attrs?.mode === 'edit' && r.attrs?.studio === false && r.attrs?.path === route;

export const pageSwitch: Scenario = {
  name: 'pageSwitch',
  after: 'open',
  description:
    'In the Pages panel, click a page’s row (the pointer resting on it first) to the canvas reporting that page ready to edit: two pages, each first opened in this launch (cold), then each again (warm).',
  async run(ctx) {
    const { win, fixture } = ctx;
    await showSidebar(win, 'Pages');
    const list = win.locator('#editor-sidebar');
    const snap = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
    expect(snap, 'no project is open');
    // The first two pages of the list after home, each with its own address.
    const pages = snap.state.site.pageOrder.filter((id) => id !== fixture.homePageId && snap.state.pages[id]?.route).slice(0, 2);
    expect(pages.length === 2, `the fixture has ${pages.length} pages besides home to switch to, not 2`);
    for (const id of pages) await list.locator(`[role="treeitem"][data-page="${id}"]`).waitFor({ timeout: 15_000 });
    await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
    await ctx.mark('scenario.start', { scenario: 'pageSwitch' });
    for (const [step, { page, kind }] of PAGE_SWITCHES.entries()) {
      const id = pages[page];
      const doc = snap.state.pages[id];
      const route = doc.route;
      const row = list.locator(`[role="treeitem"][data-page="${id}"]`);
      await ctx.mark('pageSwitch.step', { scenario: 'pageSwitch', step, kind, path: route });
      const at = Date.now();
      await row.hover();
      await sleep(Math.max(0, PAGE_HOVER_MS - (Date.now() - at)));
      await row.click();
      const ready = await ctx.waitTrace((t) => {
        const from = t.all('pageSwitch.step', forScenario('pageSwitch', 'renderer')).at(-1)?.t ?? Infinity;
        return !!t.first('canvas.pageReady', pageReadyAt(route), from);
      }, 30_000);
      const from = ready.all('pageSwitch.step', forScenario('pageSwitch', 'renderer')).at(-1)?.t ?? Infinity;
      expect(ready.first('canvas.pageReady', pageReadyAt(route), from), `step ${step}: the canvas never reported ${route} ready to edit`);
      // What the author sees: the page chosen in the list, and the preview on it, its first heading shown, editable.
      expect((await row.getAttribute('aria-selected')) === 'true', `step ${step}: the page clicked is not the one chosen in the list`);
      const frame = preview(win);
      await frame.locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 15_000 });
      const at2 = await frame
        .locator('html')
        .evaluate(() => (globalThis as unknown as { location: { pathname: string } }).location.pathname);
      expect(at2.replace(/\/$/, '') === route.replace(/\/$/, ''), `step ${step}: the preview is at ${at2}, not ${route}`);
      const heading = findHeading(doc)?.heading;
      if (heading)
        await frame
          .getByText(heading, { exact: true })
          .first()
          .waitFor({ timeout: 15_000 })
          .catch(() => {
            throw new PredicateError(`step ${step}: the preview of ${route} does not show its heading “${heading}”`);
          });
      // Work the switch set off afterwards (the workspace's save of the page chosen) lands before the next.
      await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
    }
    await ctx.mark('scenario.end', { scenario: 'pageSwitch' });
    await ctx.waitTrace(
      (t) =>
        !!t.first('scenario.end', forScenario('pageSwitch', 'renderer')) && !!t.first('scenario.end', forScenario('pageSwitch', 'main'))
    );
  },
  measure(trace) {
    const m = new Collector();
    const steps = trace.all('pageSwitch.step', forScenario('pageSwitch', 'renderer'));
    const mainSteps = trace.all('pageSwitch.step', forScenario('pageSwitch', 'main'));
    const end = m.need('scenario.end (renderer)', trace.first('scenario.end', forScenario('pageSwitch', 'renderer')));
    const endMain = m.need('scenario.end (main)', trace.first('scenario.end', forScenario('pageSwitch', 'main')));
    if (steps.length !== PAGE_SWITCHES.length || mainSteps.length !== PAGE_SWITCHES.length) {
      m.need(`pageSwitch.step (${steps.length} of the ${PAGE_SWITCHES.length} switches)`, undefined);
      return m;
    }
    if (!end || !endMain) return m;
    type One = Record<string, number>;
    const each: Array<{ kind: string; values: One }> = [];
    for (const [i, step] of steps.entries()) {
      const route = String(step.attrs?.path);
      const until = steps[i + 1]?.t ?? end.t;
      const mainFrom = mainSteps[i].t;
      const mainUntil = mainSteps[i + 1]?.t ?? endMain.t;
      const where = `step ${i}`;
      const clicked = m.need(`pages.rowClicked (${where})`, trace.first('pages.rowClicked', inProc('renderer'), step.t, until));
      const selected = m.need(`page.select (${where})`, trace.first('page.select', inProc('renderer'), step.t, until));
      const forRoute = (r: PerfRecord) => r.proc === 'renderer' && r.attrs?.path === route;
      const asked = m.need(`canvas.pageAsked (${where})`, trace.first('canvas.pageAsked', forRoute, step.t, until));
      const navigate = m.need(`canvas.pageNavigate (${where})`, trace.first('canvas.pageNavigate', forRoute, step.t, until));
      const ready = m.need(`canvas.pageReady (${where})`, trace.first('canvas.pageReady', pageReadyAt(route), step.t, until));
      const published = m.need(
        `preview.routePublished (${where})`,
        trace.first('preview.routePublished', inProc('main'), mainFrom, mainUntil)
      );
      const served = m.need(`preview.routeServed (${where})`, trace.first('preview.routeServed', inProc('main'), mainFrom, mainUntil));
      if (!clicked || !selected || !asked || !navigate || !ready || !published || !served) continue;
      if (trace.first('perf.reactCommitsUncounted')) {
        m.need('react.commits (the editor could not count React commits)', undefined);
        continue;
      }
      const selectStart = selected.t - (selected.ms ?? NaN);
      const diff = (name: string) => counter(ready, name) - counter(clicked, name);
      each.push({
        kind: String(step.attrs?.kind),
        values: {
          total: ready.t - clicked.t,
          hold: selectStart - clicked.t,
          fromSelect: ready.t - selectStart,
          select: selected.ms ?? NaN,
          ask: asked.t - selectStart,
          routePublished: published.ms ?? NaN,
          routeServed: served.ms ?? NaN,
          routeReady: navigate.t - asked.t,
          load: ready.t - navigate.t,
          documentLoads: trace.all('canvas.ready', inProc('renderer'), clicked.t, ready.t).length,
          readyRequests: typeof served.attrs?.requests === 'number' ? served.attrs.requests : NaN,
          rendererCommits: diff('react.commits'),
          renders: diff('react.renders'),
          selectorRuns: diff('store.selectorRuns'),
          mainStallMax: stallMax(trace, mainSteps[i], ready)
        }
      });
    }
    if (each.length !== PAGE_SWITCHES.length) return m;
    const COUNTS = new Set(['documentLoads', 'readyRequests', 'rendererCommits', 'renders', 'selectorRuns']);
    for (const kind of ['cold', 'warm']) {
      const of = each.filter((e) => e.kind === kind);
      for (const key of Object.keys(of[0].values)) {
        const values = of.map((e) => e.values[key]);
        const name = `pageSwitch.${kind}.${key}`;
        // Counts are totals over the kind's switches; times the mean of them (the longest stall, the longest).
        if (COUNTS.has(key)) {
          if (values.some((v) => !Number.isFinite(v))) m.need(`${name} (a switch whose count could not be told)`, undefined);
          else
            m.count(
              name,
              values.reduce((n, v) => n + v, 0)
            );
        } else if (key === 'mainStallMax') m.ms(name, Math.max(...values));
        else m.ms(name, values.reduce((n, v) => n + v, 0) / values.length);
      }
    }
    return m;
  }
};

// ---------------------------------------------------------------------------
// assets
// ---------------------------------------------------------------------------

/** The libraries `assets` measures: the large fixture's own 300 images, then grown (untimed) to 1,000. */
export const ASSET_LIBRARIES = [
  { key: 'at300', images: 300 },
  { key: 'at1000', images: 1000 }
] as const;
export const ASSET_WINDOWS = ['show', 'edit', 'scroll'] as const;
/** A wheel notch over the grid, and the most the scroll may take to reach the grid's end. */
export const ASSET_NOTCH = 400;
const ASSET_NOTCHES_MAX = 400;
const ASSET_GROWN_AT = '2026-01-02T00:00:00.000Z';

/** The images the scenario adds to reach `to`, after the fixture's own (named and drawn as fixtures.ts draws them). */
export function grownImages(from: number, to: number): Array<{ record: Record<string, unknown>; file: string; bytes: Buffer }> {
  const out: Array<{ record: Record<string, unknown>; file: string; bytes: Buffer }> = [];
  for (let i = from + 1; i <= to; i++) {
    const bytes = fixturePng(i);
    const n = String(i).padStart(3, '0');
    const file = `static/assets/fixture-${n}.png`;
    out.push({
      file,
      bytes,
      record: {
        id: `img-${n}`,
        name: `Fixture image ${n}`,
        file,
        mime: 'image/png',
        bytes: bytes.length,
        width: 96,
        height: 72,
        hash: createHash('sha256').update(bytes).digest('hex'),
        kind: 'image',
        createdAt: ASSET_GROWN_AT
      }
    });
  }
  return out;
}

/** The Assets view's grid and its scrolling body, in the sidebar. */
const ASSET_BODY = '#editor-sidebar .asset-host .panel-body';
const ASSET_TILES = `${ASSET_BODY} .asset-grid [data-asset]`;

/**
 * The show watch, run in the editor's page: the time of the click on the Assets rail button, the first frame after it
 * with the grid's tiles in view, and the first with every tile in view showing its picture. It reads the tiles from the
 * top of the grid until the first below the view, so it costs the same however many the grid holds. Source text, as
 * the frame watch is.
 */
const WATCH_SHOW = `(() => {
  const w = { clickAt: null, laidOutAt: null, picturedAt: null, inView: 0 };
  const onClick = (e) => { if (e.target && e.target.closest && e.target.closest('[data-rail="assets"]')) w.clickAt = e.timeStamp; };
  document.addEventListener('click', onClick, true);
  const tick = (t) => {
    if (w.clickAt !== null) {
      const body = document.querySelector(${JSON.stringify(ASSET_BODY)});
      const box = body && body.offsetParent ? body.getBoundingClientRect() : null;
      if (box && box.height > 0) {
        let seen = 0, pictured = 0;
        for (const tile of body.querySelectorAll('.asset-grid [data-asset]')) {
          const r = tile.getBoundingClientRect();
          if (r.top >= box.bottom) break;
          if (r.bottom <= box.top || r.height === 0) continue;
          seen++;
          const img = tile.querySelector('img');
          if (img && img.complete && img.naturalWidth > 0) pictured++;
        }
        if (seen && w.laidOutAt === null) w.laidOutAt = t;
        if (seen && pictured === seen && w.picturedAt === null) { w.picturedAt = t; w.inView = seen; }
      }
    }
    if (w.picturedAt === null) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  w.stop = () => { document.removeEventListener('click', onClick, true); return { clickAt: w.clickAt, laidOutAt: w.laidOutAt, picturedAt: w.picturedAt, inView: w.inView }; };
  globalThis.__perfShow = w;
})()`;

/** The pictures the grid holds loaded, and their decoded size (width × height × 4 bytes each). */
async function picturesHeld(win: Page): Promise<{ pictures: number; pictureBytes: number }> {
  return win.evaluate((sel) => {
    let pictures = 0;
    let pictureBytes = 0;
    type Img = { complete: boolean; naturalWidth: number; naturalHeight: number };
    for (const img of (globalThis as unknown as { document: { querySelectorAll(s: string): Iterable<Img> } }).document.querySelectorAll(
      `${sel} .asset-grid img`
    )) {
      if (!img.complete || !img.naturalWidth) continue;
      pictures++;
      pictureBytes += img.naturalWidth * img.naturalHeight * 4;
    }
    return { pictures, pictureBytes };
  }, ASSET_BODY);
}

/**
 * The grid walked from its top to its end half a view at a time, untimed: at every stop, the tiles in the page are in
 * the library's order (`ids`), none twice, those in view are one unbroken run of it (and there are some), and between
 * them the stops show every image in view. A grid that puts only some of its tiles in the page passes as one that puts
 * them all there does; one that skips, repeats or reorders an image, or shows none, does not.
 */
async function walkGrid(win: Page, ids: string[]): Promise<{ seen: number; stops: number; broken: string | null; unseen: string | null }> {
  return (await win.evaluate(`(${WALK_GRID})(${JSON.stringify(ASSET_BODY)}, ${JSON.stringify(ids)})`)) as {
    seen: number;
    stops: number;
    broken: string | null;
    unseen: string | null;
  };
}
/** The walk, run in the editor's page. Source text, as the frame watch is. */
const WALK_GRID = `async (sel, order) => {
  const body = document.querySelector(sel);
  const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const tiles = () => [...body.querySelectorAll('.asset-grid [data-asset]')];
  const at = new Map(order.map((id, i) => [id, i]));
  const seen = new Set();
  let broken = null;
  let stops = 0;
  const step = Math.max(40, Math.floor(body.clientHeight / 2));
  for (let top = 0; ; top += step) {
    body.scrollTop = Math.min(top, body.scrollHeight - body.clientHeight);
    // Until a tile is drawn across the view (a grid that draws its tiles as it scrolls has done so), and a frame more.
    const box = body.getBoundingClientRect();
    for (let i = 0; i < 30; i++) {
      await frame();
      if (tiles().some((t) => t.getBoundingClientRect().bottom > box.top && t.getBoundingClientRect().top < box.bottom)) break;
    }
    await frame();
    stops++;
    const all = tiles();
    const run = all.map((t) => t.getAttribute('data-asset') || '');
    // Every tile in the page in the library's order, none twice; those in view one unbroken run of it.
    const where = 'at ' + Math.round(body.scrollTop) + 'px the grid shows ';
    const bad = run.findIndex((id, k) => !at.has(id) || (k > 0 && at.get(id) <= at.get(run[k - 1])));
    if (bad >= 0 && !broken) broken = where + (run[bad] || 'a tile without an image') + (bad ? ' after ' + run[bad - 1] : '') + ', out of the library’s order';
    const shown = all.filter((t) => t.getBoundingClientRect().bottom > box.top && t.getBoundingClientRect().top < box.bottom).map((t) => at.get(t.getAttribute('data-asset')));
    const gap = shown.findIndex((i, k) => k > 0 && i !== shown[k - 1] + 1);
    if (gap >= 0 && !broken) broken = where + order[shown[gap]] + ' in view right after ' + order[shown[gap - 1]] + ', skipping ' + (shown[gap] - shown[gap - 1] - 1) + ' images';
    if (!shown.length && !broken) broken = where + 'no image in view';
    // Seen only once in view: a tile in the page but out of view (drawn ahead, or kept) is not shown.
    for (const i of shown) seen.add(order[i]);
    if (body.scrollTop >= body.scrollHeight - body.clientHeight - 1) break;
  }
  return { seen: seen.size, stops, broken, unseen: order.find((id) => !seen.has(id)) || null };
}`;

/**
 * The Inspector's pickers of library images `assets` opens: the image picker beside an image field, a popover, and the
 * gallery picker in a gallery's list. Each is opened from the home page, by `button` once its section is chosen.
 */
export const ASSET_PICKERS = [
  { key: 'imagePicker', label: 'image picker', button: 'Choose image…', root: '.insp-image-pop' },
  { key: 'galleryPicker', label: 'gallery picker', button: 'Choose images…', root: '.insp-pick-many' }
] as const;
/** Use the same scaled, hit-tested point as the Electron driver. Under tsx the driver's probes carry a
 * function-naming helper from their module. Provide it only while the probes run in the two documents. */
async function canvasPoint(frame: Locator, target: Locator) {
  const provided: Locator[] = [];
  try {
    for (const inPage of [frame, target]) {
      const installed = await inPage.evaluate(() => {
        const globals = globalThis as Record<string, unknown>;
        if ('__name' in globals) return false;
        globals.__name = (fn: unknown) => fn;
        return true;
      });
      if (installed) provided.push(inPage);
    }
    let point = await previewLocatorPoint(frame, target, null, true);
    for (let n = 0; !point && n < 20; n++) {
      await sleep(50);
      point = await previewLocatorPoint(frame, target, null, false);
    }
    return point;
  } finally {
    for (const inPage of provided) await inPage.evaluate(() => delete (globalThis as Record<string, unknown>).__name);
  }
}

/** The Business starter's gallery on the home page, by its heading. */
const GALLERY_HEADING = 'Recent projects';
/** The canvas's toolbar for the section chosen, whichever it is. */
const SELECTION_CHIP = '[role="toolbar"][aria-label$=" actions"]';

/** The pictures an open picker (`root`) holds loaded, and their decoded size (width × height × 4 bytes each). */
async function pickerPicturesHeld(win: Page, root: string): Promise<{ pictures: number; pictureBytes: number }> {
  return win.evaluate((sel) => {
    let pictures = 0;
    let pictureBytes = 0;
    type Img = { complete: boolean; naturalWidth: number; naturalHeight: number };
    for (const img of (globalThis as unknown as { document: { querySelectorAll(s: string): Iterable<Img> } }).document.querySelectorAll(
      `${sel} .insp-pick-grid img`
    )) {
      if (!img.complete || !img.naturalWidth) continue;
      pictures++;
      pictureBytes += img.naturalWidth * img.naturalHeight * 4;
    }
    return { pictures, pictureBytes };
  }, root);
}

/**
 * Whether every option of an open picker (`sel`) that is in its grid's view shows its picture, loaded (and some are in
 * view): an option showing the glyph for a picture that will not load is not pictured. A function
 * with no functions inside it, not source text: the page's content security policy refuses a string to evaluate, which
 * a wait that polls would evaluate again on every frame.
 */
const pickerPictured = (sel: string): boolean => {
  type Box = { top: number; bottom: number; height: number };
  type El = {
    getBoundingClientRect(): Box;
    querySelector(s: string): (El & { complete?: boolean; naturalWidth?: number }) | null;
    querySelectorAll(s: string): Iterable<El>;
  };
  const grid = (globalThis as unknown as { document: { querySelector(s: string): El | null } }).document.querySelector(
    `${sel} .insp-pick-grid`
  );
  if (!grid) return false;
  const box = grid.getBoundingClientRect();
  let seen = 0;
  for (const tile of grid.querySelectorAll('[role="option"]')) {
    const r = tile.getBoundingClientRect();
    if (r.top >= box.bottom) break;
    if (r.bottom <= box.top || r.height === 0) continue;
    seen++;
    const img = tile.querySelector('img');
    if (!img || !(img.complete && (img.naturalWidth ?? 0) > 0)) return false;
  }
  return seen > 0;
};

/**
 * What an open picker (`sel`) shows: its first and last option in its grid's view (their accessible names), and whether the grid
 * is scrolled to its top and to its end. A function with no functions inside it (see pickerPictured).
 */
const pickerView = (sel: string): { first: string | null; last: string | null; top: boolean; end: boolean; scrollTop: number } => {
  type El = {
    scrollTop: number;
    scrollHeight: number;
    clientHeight: number;
    getBoundingClientRect(): { top: number; bottom: number };
    getAttribute(n: string): string | null;
    querySelectorAll(s: string): Iterable<El>;
  };
  const grid = (globalThis as unknown as { document: { querySelector(s: string): El | null } }).document.querySelector(
    `${sel} .insp-pick-grid`
  );
  if (!grid) return { first: null, last: null, top: false, end: false, scrollTop: -1 };
  const box = grid.getBoundingClientRect();
  let first: string | null = null;
  let last: string | null = null;
  for (const o of grid.querySelectorAll('[role="option"]')) {
    const r = o.getBoundingClientRect();
    if (r.bottom <= box.top || r.top >= box.bottom) continue;
    first ??= o.getAttribute('aria-label');
    last = o.getAttribute('aria-label');
  }
  return {
    first,
    last,
    top: grid.scrollTop <= 1,
    end: grid.scrollTop >= grid.scrollHeight - grid.clientHeight - 1,
    scrollTop: Math.round(grid.scrollTop)
  };
};

/** The grid's scroll position and how far it can go. */
const gridScroll = (win: Page) =>
  win
    .locator(ASSET_BODY)
    .first()
    .evaluate((el) => {
      const b = el as unknown as { scrollTop: number; scrollHeight: number; clientHeight: number };
      return { top: b.scrollTop, max: b.scrollHeight - b.clientHeight };
    });

/** The Assets view hidden behind Pages, so showing it again is what is measured. */
async function hideAssets(win: Page) {
  const pages = win.locator('.rail [data-rail="pages"]');
  if ((await pages.getAttribute('aria-pressed')) !== 'true') await pages.click();
  await win.locator(ASSET_BODY).first().waitFor({ state: 'hidden', timeout: 15_000 });
}

/** Which tile has the focus. */
const focusedTile = (win: Page) =>
  win.evaluate(
    () =>
      (
        globalThis as unknown as { document: { activeElement: { getAttribute(n: string): string | null } | null } }
      ).document.activeElement?.getAttribute('data-asset') ?? null
  );

const atAssets =
  (at: string, window: string, edge: 'start' | 'end') =>
  (r: PerfRecord): boolean =>
    r.proc === 'renderer' && r.attrs?.scenario === 'assets' && r.attrs?.at === at && r.attrs?.window === window && r.attrs?.edge === edge;

export const assets: Scenario = {
  name: 'assets',
  after: 'open',
  description:
    'In Assets, show the grid of the fixture’s 300 images, take an edit with it shown, scroll it to its end, and walk it with the keyboard; then grow the library to 1,000 images (untimed) and do the same. Run it on large.',
  async run(ctx) {
    const { win } = ctx;
    const snap = () => win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
    const first = await snap();
    expect(first, 'no project is open');
    const own = Object.values(first.state.assets.assets).filter((a) => a.kind === 'image').length;
    expect(
      own === ASSET_LIBRARIES[0].images,
      `the fixture has ${own} images, not the ${ASSET_LIBRARIES[0].images} this scenario measures first: run it on large`
    );
    const sort = await win.evaluate(() =>
      (globalThis as unknown as { localStorage: { getItem(k: string): string | null } }).localStorage.getItem('siteorigin.assetSort')
    );
    await settledAgain(ctx);
    const periodMs = await framePeriod(win);
    expect(Number.isFinite(periodMs) && periodMs > 0, 'the editor drew no frames at rest');
    await ctx.mark('scenario.start', { scenario: 'assets' });
    for (const lib of ASSET_LIBRARIES) {
      const at = lib.key;
      if (lib.images > own) {
        // Not timed: the library grown to this size, its files written where an import puts them and their records
        // added as one change, then left until the project and the preview are quiet again.
        await hideAssets(win);
        const now = (await snap())!;
        const have = Object.values(now.state.assets.assets).filter((a) => a.kind === 'image').length;
        const grown = grownImages(have, lib.images);
        for (const g of grown) {
          mkdirSync(dirname(join(ctx.projectDir, g.file)), { recursive: true });
          writeFileSync(join(ctx.projectDir, g.file), g.bytes);
        }
        const refused = await win.evaluate(
          async (records) => {
            const r = await (globalThis as unknown as EditorPage).builder.project.apply(
              { operations: records.map((asset) => ({ type: 'asset.add', asset })) } as never,
              { label: 'Benchmark images' }
            );
            return r.ok ? null : (r.error?.message ?? 'no reason given');
          },
          grown.map((g) => g.record)
        );
        expect(refused === null, `adding the benchmark's images was refused: ${refused}`);
        await settledAgain(ctx);
      }
      const now = (await snap())!;
      const images = Object.values(now.state.assets.assets).filter((a) => a.kind === 'image');
      expect(images.length === lib.images, `the library holds ${images.length} images, not ${lib.images}`);
      expect(!now.missingAssets.length, `${now.missingAssets.length} of the library's images have missing files`);
      const order = sortAssets(images, isAssetSort(sort) ? sort : 'newest').map((a) => a.id);

      // Shown: from the rail button's click to the grid's tiles in view, then to each of them showing its picture.
      await hideAssets(win);
      await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
      await win.evaluate(WATCH_SHOW);
      await watchFrames(win);
      await ctx.mark('assets.window', { scenario: 'assets', at, window: 'show', edge: 'start' });
      await win.locator('.rail [data-rail="assets"]').click();
      await win.waitForFunction(
        () => (globalThis as unknown as { __perfShow: { picturedAt: number | null } }).__perfShow.picturedAt !== null,
        undefined,
        { timeout: 30_000, polling: 100 }
      );
      const shown = (await win.evaluate('globalThis.__perfShow.stop()')) as {
        clickAt: number | null;
        laidOutAt: number | null;
        picturedAt: number | null;
        inView: number;
      };
      await ctx.mark('assets.window', {
        scenario: 'assets',
        at,
        window: 'show',
        edge: 'end',
        ...(await framesSeen(win, periodMs)),
        showMs: shown.clickAt !== null && shown.laidOutAt !== null ? shown.laidOutAt - shown.clickAt : -1,
        picturesMs: shown.clickAt !== null && shown.picturedAt !== null ? shown.picturedAt - shown.clickAt : -1,
        inView: shown.inView,
        tiles: await win.locator(ASSET_TILES).count()
      });
      expect(shown.inView > 0, 'the grid showed no tiles in view');
      expect(
        (await win.locator(ASSET_TILES).first().getAttribute('data-asset')) === order[0],
        'the grid does not start with the first image in its order'
      );

      // An edit elsewhere with the grid shown: the project the editor receives is drawn again.
      await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
      const before = (await snap())!;
      await ctx.mark('assets.window', { scenario: 'assets', at, window: 'edit', edge: 'start' });
      const heading = `Assets heading ${ctx.iteration} ${at}`;
      const refused = await win.evaluate(
        async ([pageId, nodeId, text]) => {
          const r = await (globalThis as unknown as EditorPage).builder.project.apply(
            { operations: [{ type: 'instance.setProp', owner: { kind: 'page', id: pageId }, nodeId, prop: 'heading', value: text }] },
            { label: 'Benchmark edit' }
          );
          return r.ok ? null : (r.error?.message ?? 'no reason given');
        },
        [ctx.fixture.homePageId, ctx.fixture.heroId, heading] as const
      );
      expect(refused === null, `the edit was refused: ${refused}`);
      const target = before.revision + 1;
      await ctx.waitTrace((t) => !!t.first('canvas.revisionApplied', atRevision(target)), 30_000);
      await sleep(ctx.settleMs);
      await ctx.mark('assets.window', { scenario: 'assets', at, window: 'edit', edge: 'end', revision: target });
      expect(
        findHeading((await snap())!.state.pages[ctx.fixture.homePageId], ctx.fixture.heroId)?.heading === heading,
        'the project does not hold the edit made with the grid shown'
      );

      // Scrolled with the wheel from the grid's top to its end.
      const body = await win.locator(ASSET_BODY).first().boundingBox();
      expect(body, 'the grid has no box');
      await win.mouse.move(body.x + body.width / 2, body.y + body.height / 2);
      expect((await gridScroll(win)).top === 0, 'the grid is not at its top before the scroll');
      await sleep(500);
      await watchFrames(win);
      await ctx.mark('assets.window', { scenario: 'assets', at, window: 'scroll', edge: 'start' });
      let notches = 0;
      let pos = await gridScroll(win);
      while (pos.top < pos.max - 1 && notches < ASSET_NOTCHES_MAX) {
        await input(win.mouse.wheel(0, ASSET_NOTCH), 'a wheel notch');
        notches++;
        await sleep(STEP_MS);
        pos = await gridScroll(win);
      }
      await ctx.mark('assets.window', {
        scenario: 'assets',
        at,
        window: 'scroll',
        edge: 'end',
        notches,
        ...(await framesSeen(win, periodMs))
      });
      expect(
        pos.top >= pos.max - 1,
        `the wheel took the grid ${Math.round(pos.top)} of its ${Math.round(pos.max)}px in ${notches} notches`
      );
      // At its end, the last image is there, showing its picture once it has loaded.
      await sleep(1000);
      const lastTile = win.locator(`${ASSET_BODY} .asset-grid [data-asset="${order[order.length - 1]}"]`);
      expect(await lastTile.count(), 'the grid’s end does not show the last image');
      const lastShown = await lastTile
        .locator('img')
        .evaluate(
          (img) =>
            (img as unknown as { complete: boolean; naturalWidth: number }).complete &&
            (img as unknown as { naturalWidth: number }).naturalWidth > 0
        )
        .catch(() => false);
      expect(lastShown, 'the grid’s last image does not show its picture');
      const held = await picturesHeld(win);
      await ctx.mark('assets.held', { scenario: 'assets', at, ...held });
      expect(held.pictures > 0, 'the grid holds no pictures at its end');

      // Not timed: the grid shows the whole library, in its order, from its top to its end.
      const walked = await walkGrid(win, order);
      expect(!walked.broken, `walking the grid: ${walked.broken}`);
      expect(
        walked.seen === lib.images && !walked.unseen,
        `walking the grid in ${walked.stops} stops showed ${walked.seen} of the library's ${lib.images} images (not ${walked.unseen})`
      );

      // Not timed: the keyboard walks the whole grid (End, Home, arrows) and Enter opens the image focused.
      await win
        .locator(ASSET_BODY)
        .first()
        .evaluate((el) => ((el as unknown as { scrollTop: number }).scrollTop = 0));
      await sleep(300);
      await win.locator(ASSET_TILES).first().focus();
      expect((await focusedTile(win)) === order[0], 'the first tile would not take the focus');
      await win.keyboard.press('End');
      expect((await focusedTile(win)) === order[order.length - 1], `End moved the focus to ${await focusedTile(win)}, not the last image`);
      await win.keyboard.press('Home');
      expect((await focusedTile(win)) === order[0], `Home moved the focus to ${await focusedTile(win)}, not the first image`);
      await win.keyboard.press('ArrowRight');
      expect((await focusedTile(win)) === order[1], 'ArrowRight did not move the focus to the second image');
      const cols = await win
        .locator(ASSET_TILES)
        .evaluateAll(
          (els) =>
            els.filter((e) => (e as unknown as { offsetTop: number }).offsetTop === (els[0] as unknown as { offsetTop: number }).offsetTop)
              .length
        );
      await win.keyboard.press('ArrowDown');
      expect((await focusedTile(win)) === order[1 + cols], `ArrowDown did not move the focus one row (${cols} images) down`);
      await win.keyboard.press('Enter');
      const name = (now.state.assets.assets[order[1 + cols]] as { name: string }).name;
      const opened = win.locator('#editor-sidebar .asset-detail .asset-ident h4');
      await opened.waitFor({ timeout: 15_000 });
      expect(((await opened.textContent()) ?? '').trim() === name, `Enter opened “${await opened.textContent()}”, not ${name}`);
      await win.locator('#editor-sidebar .asset-detail .asset-back').click();
      await win.locator(ASSET_TILES).first().waitFor({ timeout: 15_000 });
      expect((await focusedTile(win)) === order[1 + cols], 'Back did not return the focus to the image it opened');

      // The Inspector's two pickers of library images, with Assets still shown: the image picker on the home hero's
      // Image (Choose image…: the fixture's hero has none) and the gallery picker on its gallery's images (Choose images…). From the press to the picker
      // open with every option in its view showing its picture, then (untimed) scrolled to its end. The section is
      // chosen on the canvas, and put back afterwards (nothing selected, the right panel's view as it was), so the next
      // picker and the next library start as this one did.
      const hero = findHeading((await snap())!.state.pages[ctx.fixture.homePageId], ctx.fixture.heroId)?.heading ?? heading;
      const names = order.map((id) => (now.state.assets.assets[id] as { name: string }).name);
      for (const pk of ASSET_PICKERS) {
        const tiles = `${pk.root} .insp-pick-grid [role="option"]`;
        // The right panel's view on screen, if any: read at once, as the AI may have put the panel away.
        const dockTab = (await win.evaluate(
          `document.querySelector('.rail-right :is([data-rail="inspect"], [data-rail="styles"])[aria-pressed="true"]')?.getAttribute('data-rail') ?? null`
        )) as string | null;
        // In the middle of the page's view, clear of the shared header that stays on top of it.
        const section = preview(win)
          .getByRole('heading', {
            name: pk.key === 'imagePicker' ? hero : GALLERY_HEADING,
            exact: true,
            level: pk.key === 'imagePicker' ? 1 : 2
          })
          .first();
        // The preview can be scaled while both sides are open. Map the heading through the frame
        // and hit-test the point on the page and in the editor before sending the real click.
        const frame = win.locator('.frame-box iframe');
        const point = await canvasPoint(frame, section);
        expect(point, `the ${pk.label}'s section heading cannot be clicked on the canvas`);
        await win.mouse.click(point.x, point.y);
        await showRailView(win, 'inspect');
        const open = win.locator('#dock-panel-inspect').getByRole('button', { name: pk.button, exact: true }).first();
        await open.waitFor({ timeout: 15_000 });
        await open.scrollIntoViewIfNeeded();
        await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
        await ctx.mark('assets.window', { scenario: 'assets', at, window: pk.key, edge: 'start' });
        await open.click();
        await win.locator(tiles).first().waitFor({ timeout: 15_000 });
        await win.waitForFunction(pickerPictured, pk.root, { timeout: 30_000, polling: 'raf' });
        await ctx.mark('assets.window', { scenario: 'assets', at, window: pk.key, edge: 'end', tiles: await win.locator(tiles).count() });
        const atTop = await win.evaluate(pickerView, pk.root);
        expect(
          atTop.top && (atTop.first ?? '').startsWith(names[0]),
          `the ${pk.label} opens on “${atTop.first}” at ${atTop.scrollTop}px, not ${names[0]} at its top`
        );
        const grid = win.locator(`${pk.root} .insp-pick-grid`).first();
        for (let i = 0; i < ASSET_NOTCHES_MAX; i++) {
          const end = await grid.evaluate((el) => {
            const g = el as unknown as { scrollTop: number; scrollHeight: number; clientHeight: number };
            g.scrollTop = Math.min(g.scrollTop + g.clientHeight, g.scrollHeight - g.clientHeight);
            return g.scrollTop >= g.scrollHeight - g.clientHeight - 1;
          });
          await sleep(STEP_MS * 2);
          if (end) break;
        }
        await sleep(1000);
        await win.waitForFunction(pickerPictured, pk.root, { timeout: 30_000, polling: 'raf' });
        const atEnd = await win.evaluate(pickerView, pk.root);
        expect(
          atEnd.end && (atEnd.last ?? '').startsWith(names[names.length - 1]),
          `the ${pk.label} ends with “${atEnd.last}” at ${atEnd.scrollTop}px, not ${names[names.length - 1]} at its end`
        );
        await ctx.mark('assets.pickerHeld', { scenario: 'assets', at, picker: pk.key, ...(await pickerPicturesHeld(win, pk.root)) });
        await win.locator(tiles).last().focus();
        await win.keyboard.press('Escape');
        await win.locator(`${pk.root} .insp-pick-grid`).first().waitFor({ state: 'detached', timeout: 15_000 });
        if (dockTab) await showRailView(win, dockTab);
        for (let i = 0; i < 4 && (await win.locator(SELECTION_CHIP).count()); i++) await win.keyboard.press('Escape');
        expect(!(await win.locator(SELECTION_CHIP).count()), `a section stayed selected after the ${pk.label}`);
      }
    }
    await ctx.mark('scenario.end', { scenario: 'assets' });
    await ctx.waitTrace(
      (t) => !!t.first('scenario.end', forScenario('assets', 'renderer')) && !!t.first('scenario.end', forScenario('assets', 'main'))
    );
  },
  measure(trace) {
    const m = new Collector();
    m.need('scenario.start (renderer)', trace.first('scenario.start', forScenario('assets', 'renderer')));
    for (const { key: at } of ASSET_LIBRARIES) {
      const p = `assets.${at}`;
      const edge = (w: string, e: 'start' | 'end') =>
        m.need(`assets.window ${at} ${w} ${e}`, trace.first('assets.window', atAssets(at, w, e)));
      const gained = (from: PerfRecord, to: PerfRecord, name: string) => counter(to, name) - counter(from, name);
      for (const w of ASSET_WINDOWS) {
        const start = edge(w, 'start');
        const end = edge(w, 'end');
        if (!start || !end) continue;
        const q = `${p}.${w}`;
        if (trackless(start) || trackless(end)) m.need(`${q}.renders (the editor did not count component renders)`, undefined);
        else m.count(`${q}.renders`, gained(start, end, 'react.renders'));
        if (end.c?.['panel.assets.renders'] === undefined) m.need(`${q} (the assets panel was not mounted)`, undefined);
        else {
          m.count(`${q}.assetsRenders`, gained(start, end, 'panel.assets.renders'));
          m.ms(`${q}.assetsRenderMs`, gained(start, end, 'panel.assets.renderMs'));
        }
        commits(m, trace, `${q}.rendererCommits`, start, end);
        if (w === 'edit') {
          const revision = end.attrs?.revision as number;
          const received = m.need(
            `renderer.snapshotReceived (${at})`,
            trace.first('renderer.snapshotReceived', atRevision(revision), start.t, end.t)
          );
          m.since(
            `${q}.commitMs`,
            received,
            m.need(
              `renderer.commit (${at})`,
              trace.first('renderer.commit', (r) => r.proc === 'renderer' && r.attrs?.revision === revision, received?.t ?? Infinity, end.t)
            )
          );
          continue;
        }
        for (const k of ['frames', 'droppedFrames', 'longTasks'] as const) {
          const v = end.attrs?.[k];
          if (typeof v === 'number') m.count(`${q}.${k}`, v);
          else m.need(`${q}.${k} (the frame watch)`, undefined);
        }
        for (const k of ['longTaskMs', 'longestFrameMs'] as const) {
          const v = end.attrs?.[k];
          if (typeof v === 'number') m.ms(`${q}.${k}`, v);
          else m.need(`${q}.${k} (the frame watch)`, undefined);
        }
        if (w === 'show') {
          for (const k of ['showMs', 'picturesMs'] as const) {
            const v = end.attrs?.[k];
            if (typeof v === 'number' && v >= 0) m.ms(`${p}.${k}`, v);
            else m.need(`${p}.${k} (the show watch)`, undefined);
          }
          m.count(`${p}.tiles`, Number(end.attrs?.tiles));
          m.count(`${p}.tilesInView`, Number(end.attrs?.inView));
        } else {
          m.since(`${q}.ms`, start, end);
          m.count(`${q}.notches`, Number(end.attrs?.notches));
        }
      }
      const held = m.need(
        `assets.held ${at}`,
        trace.first('assets.held', (r) => r.proc === 'renderer' && r.attrs?.scenario === 'assets' && r.attrs?.at === at)
      );
      if (held) {
        m.count(`${p}.picturesHeld`, Number(held.attrs?.pictures));
        m.count(`${p}.pictureBytes`, Number(held.attrs?.pictureBytes), 'bytes');
      }
      // The Inspector's pickers: what opening each rendered and put in the page, and the pictures it holds at its end.
      for (const { key: pk } of ASSET_PICKERS) {
        const q = `${p}.${pk}`;
        const start = edge(pk, 'start');
        const end = edge(pk, 'end');
        if (start && end) {
          if (trackless(start) || trackless(end)) m.need(`${q}.renders (the editor did not count component renders)`, undefined);
          else m.count(`${q}.renders`, gained(start, end, 'react.renders'));
          commits(m, trace, `${q}.rendererCommits`, start, end);
          m.count(`${q}.tiles`, Number(end.attrs?.tiles));
        }
        const held = m.need(
          `assets.pickerHeld ${at} ${pk}`,
          trace.first(
            'assets.pickerHeld',
            (r) => r.proc === 'renderer' && r.attrs?.scenario === 'assets' && r.attrs?.at === at && r.attrs?.picker === pk
          )
        );
        if (held) {
          m.count(`${q}.picturesHeld`, Number(held.attrs?.pictures));
          m.count(`${q}.pictureBytes`, Number(held.attrs?.pictureBytes), 'bytes');
        }
      }
    }
    return m;
  }
};

// ---------------------------------------------------------------------------
// create, createAgain
// ---------------------------------------------------------------------------

/** How long a creation may take, from Create to its home page ready to edit in the canvas. */
const CREATE_MS = 240_000;

/** The projects `create` and `createAgain` make, each in its own folder in the app's default projects folder. */
export const CREATED_NAMES = { create: 'Perf created', createAgain: 'Perf created again' } as const;

/** A lock entry npm installs on this computer: optional packages bound to another OS or CPU are skipped (npm ci). */
export function installsHere(
  entry: { os?: string[]; cpu?: string[]; libc?: string[]; link?: boolean },
  platform: string = process.platform,
  arch: string = process.arch
): boolean {
  if (entry.link) return false;
  const fits = (list: string[] | undefined, value: string) => {
    if (!list?.length) return true;
    if (list.includes(`!${value}`)) return false;
    const allowed = list.filter((v) => !v.startsWith('!'));
    return !allowed.length || allowed.includes(value);
  };
  // libc is told only on Linux, and only by npm itself: an entry bound to one is not checked here.
  return fits(entry.os, platform) && fits(entry.cpu, arch) && !(platform === 'linux' && entry.libc?.length);
}

/** A package as the lock records it: what it needs, and the computers it is made for. */
interface LockEntry {
  os?: string[];
  cpu?: string[];
  libc?: string[];
  link?: boolean;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}

/**
 * The lock's packages `npm ci` installs on this computer: those the project needs, followed through what each needs
 * (optional and required peers too), each found as Node finds it from where it is needed, leaving out the optional
 * ones made for another OS or CPU and anything only they need.
 */
export function installedPackages(
  packages: Record<string, LockEntry>,
  platform: string = process.platform,
  arch: string = process.arch
): string[] {
  const found = new Set<string>();
  const needs = (e: LockEntry, root: boolean) => [
    ...Object.keys(e.dependencies ?? {}),
    ...Object.keys(e.optionalDependencies ?? {}),
    ...(root ? Object.keys(e.devDependencies ?? {}) : []),
    ...Object.keys(e.peerDependencies ?? {}).filter((n) => !e.peerDependenciesMeta?.[n]?.optional)
  ];
  const resolve = (from: string, name: string): string | null => {
    for (let at = from; ; at = at.includes('/node_modules/') ? at.slice(0, at.lastIndexOf('/node_modules/')) : '') {
      const key = at ? `${at}/node_modules/${name}` : `node_modules/${name}`;
      if (packages[key]) return key;
      if (!at) return null;
    }
  };
  const visit = (key: string) => {
    for (const name of needs(packages[key], key === '')) {
      const dep = resolve(key, name);
      if (!dep || found.has(dep) || !installsHere(packages[dep], platform, arch)) continue;
      found.add(dep);
      visit(dep);
    }
  };
  visit('');
  return [...found].sort();
}

/**
 * The packages of `dir`'s lock that `npm ci` installs here and that are not in its node_modules: a created project's
 * website tools must be whole and its own, so they install, build and run without the app.
 */
export function missingPackages(dir: string): string[] {
  const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8')) as { packages?: Record<string, LockEntry> };
  return installedPackages(lock.packages ?? {}).filter((key) => !existsSync(join(dir, key, 'package.json')));
}

/**
 * The node_modules folder of the install that serves the project in `dir`, links resolved: the project's own, or the
 * shared store's entry its node_modules links to (#3826), found through SvelteKit's package.
 */
export function installedModules(dir: string): string {
  const kit = realpathSync(join(dir, 'node_modules', '@sveltejs', 'kit'));
  const at = kit.lastIndexOf(`${sep}node_modules${sep}`);
  return kit.slice(0, at + `${sep}node_modules`.length);
}

/**
 * Make a project from the New project dialog, as a person does: on Welcome, New project, a name, the Business starter
 * with its sample images in the default folder, Create; until the canvas reports its home page ready to edit.
 * `createAgain` closes that project and makes a second one the same way, in the same launch: what the second project
 * made with this app costs. The profile's npm cache holds every package the starter installs (the runner copies the
 * fixtures' in), so setup installs offline, as for an author whose npm cache already holds them.
 */
function createScenario(name: 'create' | 'createAgain', after: 'launch' | 'create'): Scenario {
  const projectName = CREATED_NAMES[name];
  const expected = () => {
    const state = createStarterState('business', projectName, true);
    const home = state.pages[state.site.homePageId];
    // The library gets one record per sample image the app ships, made as each is imported (controller.ts).
    return {
      pages: Object.keys(state.pages).length,
      assets: Object.keys(state.assets.assets).filter((id) => themeSamples(state.site.themeId).some((a) => a.id === id)).length,
      homeRoute: home.route,
      heading: findHeading(home)?.heading ?? ''
    };
  };
  const createdHomeReady = (route: string) => (r: PerfRecord) =>
    r.proc === 'renderer' && r.attrs?.mode === 'edit' && r.attrs?.studio === false && r.attrs?.path === route;
  return {
    name,
    after,
    description:
      name === 'create'
        ? 'Create a project from the Business starter with sample images in the New project dialog, from opening the dialog to the canvas reporting its home page ready to edit.'
        : 'Close the project made by create and make a second one the same way, in the same launch.',
    async run(ctx) {
      const { win } = ctx;
      const want = expected();
      expect(want.heading && want.assets > 0, 'the Business starter has no sample images or no hero heading to check');
      if (name === 'createAgain') {
        // Back on Welcome, as the first creation started: closing the first project is not timed.
        const closed = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.projects.close());
        expect(closed.ok, 'the project create made could not be closed');
        await win.locator('.welcome').waitFor({ timeout: 60_000 });
      }
      expect(await win.locator('.welcome').isVisible(), 'creating starts from Welcome, and Welcome is not showing');
      const parent = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.dialogs.defaultProjectsFolder());
      const dir = join(parent, projectFolderName(projectName));
      // Each iteration makes the project afresh in a folder that is not there yet.
      rmSync(dir, { recursive: true, force: true });
      // A screen change saves the workspace 300 ms later: that lands before the creation starts, not in it.
      await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
      await ctx.mark('scenario.start', { scenario: name });
      await win.locator('.welcome-action').first().click();
      const dialog = win.getByRole('dialog', { name: 'New project' });
      await dialog.waitFor({ timeout: 30_000 });
      // The design first (#4988): Business, from the gallery and its preview.
      await dialog.getByRole('button', { name: 'Business', exact: true }).click();
      await dialog.getByRole('button', { name: 'Use this design' }).click();
      // Create waits for the check of the website tools; it must find every one of them on this computer.
      const tools = dialog.locator('#new-project-tools');
      for (let end = Date.now() + 60_000; (await tools.getAttribute('data-tools')) === 'checking';) {
        expect(Date.now() < end, 'the New project dialog never finished checking the website tools');
        await sleep(25);
      }
      const said = await tools.getAttribute('data-tools');
      expect(
        said === 'local',
        `the New project dialog says the website tools are ${said}, not on this computer: the profile's npm cache does not hold the starter's packages`
      );
      expect((await dialog.locator('.np-summary-name').innerText()) === 'Business', 'the Business starter is not the one chosen');
      await dialog.getByRole('button', { name: 'Project options' }).click();
      expect(await dialog.getByRole('switch', { name: 'Include sample images' }).isChecked(), 'sample images are not included');
      await dialog.getByLabel('Site name').fill(projectName);
      const create = dialog.getByRole('button', { name: 'Create project' });
      for (let end = Date.now() + 30_000; !(await create.isEnabled());) {
        expect(Date.now() < end, 'Create project never became available');
        await sleep(25);
      }
      await create.click();
      // The new project in the editor, then its home page ready to edit in the canvas.
      const real = () => (existsSync(dir) ? realpathSync(dir) : dir);
      const deadline = Date.now() + CREATE_MS;
      let snap: Awaited<ReturnType<BuilderApi['project']['snapshot']>> = null;
      while (Date.now() < deadline) {
        snap = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
        if (snap && snap.dir === real()) break;
        const problem = await dialog
          .locator('#new-project-error')
          .textContent({ timeout: 50 })
          .catch(() => null);
        expect(!problem, `the project was not created: ${problem}`);
        await sleep(50);
      }
      expect(snap && snap.dir === real(), `the new project did not open: ${snap?.dir ?? 'no project is open'}`);
      expect(!snap.readOnly, `the new project opened read-only: ${snap.readOnly?.reason ?? ''}`);
      const pages = Object.keys(snap.state.pages).length;
      const assets = Object.keys(snap.state.assets.assets).length;
      expect(pages === want.pages, `the new project has ${pages} pages, not the starter's ${want.pages}`);
      expect(assets === want.assets, `the new project has ${assets} images, not the starter's ${want.assets} samples`);
      expect(
        findHeading(snap.state.pages[snap.state.site.homePageId])?.heading === want.heading,
        'the new project’s home hero has another heading'
      );
      const t = await ctx.waitTrace(
        (t) => !!t.first('canvas.ready', createdHomeReady(want.homeRoute), forScenarioStart(t, name)),
        CREATE_MS
      );
      expect(
        t.first('canvas.ready', createdHomeReady(want.homeRoute), forScenarioStart(t, name)),
        'the canvas never reported the new project’s home page ready to edit'
      );
      await preview(win).getByRole('heading', { name: want.heading, exact: true, level: 1 }).first().waitFor({ timeout: 30_000 });
      // Its sample images are files of its own, and its website tools a whole install npm made, there for good: the
      // shared store's for its lock (#3826), which its node_modules links to, or one of its own.
      for (const a of Object.values(snap.state.assets.assets))
        expect(existsSync(join(dir, a.file)), `the sample image ${a.file} is not in the new project`);
      const missing = missingPackages(dir);
      expect(!missing.length, `the new project's node_modules lacks ${missing.length} locked packages (${missing.slice(0, 3).join(', ')})`);
      const modules = installedModules(dir);
      const hidden = join(modules, '.package-lock.json');
      expect(existsSync(hidden), 'the new project’s website tools have no lock of their own (npm’s hidden lockfile)');
      if (modules === join(real(), 'node_modules')) {
        const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name: string };
        expect(
          (JSON.parse(readFileSync(hidden, 'utf8')) as { name?: string }).name === pkg.name,
          'the new project’s node_modules was installed for another package'
        );
        expect(existsSync(join(dir, '.siteorigin', 'cache', 'deps.json')), 'the new project does not record its website tools as set up');
      } else {
        const store = realpathSync(join(await ctx.app.evaluate(({ app }) => app.getPath('userData')), 'website-tools'));
        expect(
          modules.startsWith(store + sep),
          `the new project’s node_modules links to ${modules}, neither its own nor the shared store’s`
        );
      }
      await sleep(ctx.settleMs);
      await ctx.mark('scenario.end', { scenario: name });
      await ctx.waitTrace(
        (t) => !!t.first('scenario.end', forScenario(name, 'renderer')) && !!t.first('scenario.end', forScenario(name, 'main'))
      );
    },
    measure(trace) {
      const m = new Collector();
      const want = expected();
      const begin = trace.first('scenario.start', forScenario(name, 'renderer'));
      const end = m.need('scenario.end (main)', trace.first('scenario.end', forScenario(name, 'main'), begin?.t));
      const from = begin?.t ?? Infinity;
      const to = end?.t ?? -Infinity;
      // The dialog: New project pressed, the form on screen, and the check of the website tools that Create waits for.
      const asked = m.need('newProject.requested', trace.first('newProject.requested', inProc('renderer'), from, to));
      const shown = m.need('newProject.formShown', trace.first('newProject.formShown', inProc('renderer'), asked?.t ?? Infinity, to));
      const known = m.need('newProject.toolsKnown', trace.first('newProject.toolsKnown', inProc('renderer'), asked?.t ?? Infinity, to));
      m.since(`${name}.dialogShown`, asked, shown);
      m.since(`${name}.dialogReady`, asked, known);
      const check = m.need('controller.websiteTools', trace.first('controller.websiteTools', inProc('main'), asked?.t ?? Infinity, to));
      m.span(`${name}.websiteTools`, check);
      m.count(`${name}.dialogIdealTrees`, delta(check, 'tools.idealTrees'));
      m.ms(`${name}.dialogStallMax`, asked && known ? stallMax(trace, asked, known) : undefined);
      // The creation: Create pressed, to the new project's home page ready to edit.
      const req = m.need('create.requested', trace.first('create.requested', inProc('renderer'), known?.t ?? Infinity, to));
      const at = req?.t ?? Infinity;
      const total = m.need('controller.create', trace.first('controller.create', inProc('main'), at, to));
      const inside = (n: string) => m.need(n, trace.first(n, inProc('main'), startOf(total) ?? Infinity, total?.t ?? -Infinity));
      m.span(`${name}.controller`, total);
      m.span(`${name}.files`, inside('create.files'));
      const images = inside('create.images');
      m.span(`${name}.images`, images);
      const session = inside('session.create');
      m.span(`${name}.session`, session);
      m.span(`${name}.session.writeDocs`, inside('session.create.writeDocs'));
      const publish = inside('session.publish');
      m.span(`${name}.publish`, publish);
      // The publication's site icons, drawn in the media worker, and its generated files written.
      const inPublish = (n: string) => m.need(n, trace.first(n, inProc('main'), startOf(publish) ?? Infinity, publish?.t ?? -Infinity));
      m.span(`${name}.publish.icons`, inPublish('session.publish.icons'));
      m.span(`${name}.publish.write`, inPublish('session.publish.write'));
      // Both of the first publication's generations, the website's and the preview's.
      const variant = (v: string) =>
        trace.all(
          'session.generate',
          (r) => r.proc === 'main' && r.attrs?.variant === v,
          startOf(session) ?? Infinity,
          session?.t ?? -Infinity
        );
      const clean = variant('clean');
      const dev = variant('dev');
      if (!clean.length) m.need('session.generate (clean)', undefined);
      if (!dev.length) m.need('session.generate (dev)', undefined);
      if (clean.length && dev.length)
        m.ms(
          `${name}.generate`,
          [...clean, ...dev].reduce((n, r) => n + (r.ms ?? NaN), 0)
        );
      m.span(`${name}.session.localState`, inside('session.create.localState'));
      m.span(`${name}.lock`, inside('create.lock'));
      m.span(`${name}.trust`, inside('create.trust'));
      // Setting up the website tools: the checks of what they need, npm, and the marker that they are set up.
      // The editor opens before they are (#3830): the setup may begin while the photos are encoded, and ends once the
      // project's first preview start has moved them in, after the create call has returned.
      const after = (n: string) => m.need(n, trace.first(n, inProc('main'), startOf(total) ?? Infinity, to));
      const deps = after('create.dependencies');
      m.span(`${name}.dependencies`, deps);
      const within = (n: string) => trace.all(n, inProc('main'), startOf(deps) ?? Infinity, deps?.t ?? -Infinity);
      // A project whose lock's install the shared store has already (#3826; `createAgain` from the starter) is linked
      // to it with no npm at all, as its `tools.store` spans say: then none of npm's steps are there to measure. One
      // installed in the store has no marker (the project's own install has).
      // So is one whose entry was installed from the tools shipped with the app (#3828; `shipped` on its span).
      const stored = within('tools.store');
      if (!stored.length || !stored.every((r) => r.attrs?.installed === false || r.attrs?.shipped === true)) {
        const checks = within('tools.check');
        if (!checks.length) m.need('tools.check', undefined);
        else
          m.ms(
            `${name}.tools.check`,
            checks.reduce((n, r) => n + (r.ms ?? NaN), 0)
          );
        const npm = within('tools.npm');
        if (!npm.length) m.need('tools.npm', undefined);
        else
          m.ms(
            `${name}.tools.npm`,
            npm.reduce((n, r) => n + (r.ms ?? NaN), 0)
          );
        const marker = within('tools.marker')[0];
        if (stored.length) {
          if (marker) m.span(`${name}.tools.marker`, marker);
        } else m.span(`${name}.tools.marker`, m.need('tools.marker', marker));
      }
      m.span(`${name}.makeWay`, inside('create.makeWay'));
      m.span(`${name}.attach`, inside('controller.attach'));
      m.span(`${name}.startRuntime`, after('controller.startRuntime'));
      const ready = m.need('canvas.ready', trace.first('canvas.ready', createdHomeReady(want.homeRoute), at, to));
      m.since(
        `${name}.editorShown`,
        req,
        m.need(
          'renderer.commit (editor)',
          trace.first('renderer.commit', (r) => r.attrs?.screen === 'editor', at, to)
        )
      );
      previewStart(m, trace, name, req, at, ready);
      // The headline: Create pressed, to the new project's home page ready to edit.
      m.since(`${name}.canvasReady`, req, ready);
      m.since(`${name}.fromDialog`, asked, ready);
      if (typeof images?.attrs?.images === 'number') m.count(`${name}.imagesImported`, images.attrs.images);
      else if (images) m.need('create.images (the images it imported)', undefined);
      m.count(`${name}.fileWrites`, delta(total, 'fs.writes'));
      m.count(`${name}.imageFileWrites`, delta(images, 'fs.writes'));
      m.count(`${name}.publishFileWrites`, delta(publish, 'fs.writes'));
      m.count(`${name}.durableWrites`, delta(total, 'fs.durableWrites'));
      m.count(`${name}.fsyncs`, delta(total, 'fs.fsyncs'));
      m.count(`${name}.filesRead`, delta(total, 'files.read'));
      m.count(`${name}.filesHashed`, delta(total, 'files.hashed'));
      m.count(`${name}.npmRuns`, delta(deps, 'tools.npmRuns'));
      m.count(`${name}.idealTrees`, delta(deps, 'tools.idealTrees'));
      m.count(`${name}.toolChecks`, within('tools.check').length);
      m.ms(`${name}.mainStallMax`, req && ready ? stallMax(trace, req, ready) : undefined);
      return m;
    }
  };
}

export const create = createScenario('create', 'launch');
export const createAgain = createScenario('createAgain', 'create');

// ---------------------------------------------------------------------------
// drag
// ---------------------------------------------------------------------------

/** `drag`'s pointer path, one move every STEP_MS: from the grip down the canvas, into the band along its bottom edge,
 *  held there (a hand never holds still: a pixel either way each move) while the page scrolls under it, then back up
 *  to the middle of the canvas, where it is let go. */
export const DRAG_MOVES = { down: 10, toEdge: 15, hold: 120, back: 15 } as const;
/** How far inside the bottom edge the pointer is held: halfway into the 56 px band, about 440 px a second. */
const DRAG_EDGE_INSET = 28;
/** How far the page must have scrolled under the held pointer, in the page's pixels. */
const DRAG_MIN_SCROLL = 300;

/** The editor's mark for one edge of `drag`'s window, in one attempt (any attempt without one). */
const atDrag =
  (edge: 'start' | 'end', attempt?: number) =>
  (r: PerfRecord): boolean =>
    r.proc === 'renderer' &&
    r.attrs?.scenario === 'drag' &&
    r.attrs?.edge === edge &&
    (attempt === undefined || r.attrs?.attempt === attempt);

/** The page's sections, by ID, from the project the editor holds. */
const homeRoots = async (win: Page, pageId: string): Promise<{ revision: number; roots: string[]; names: string[] }> => {
  const s = await snapshotOf(win);
  expect(s, 'no project is open');
  const page = s.state.pages[pageId];
  return { revision: s.revision, roots: page.rootIds, names: page.rootIds.map((id) => displayName(s.state, page.nodes[id])) };
};

export const drag: Scenario = {
  name: 'drag',
  after: 'open',
  description:
    'Pick up the home hero by its grip, hold it in the band along the canvas’s bottom edge while the page scrolls, then let it go in the middle of the canvas, and check it moved where the drop line said.',
  async run(ctx) {
    const { win, fixture } = ctx;
    const before = await snapshotOf(win);
    expect(before, 'no project is open');
    const shownHeading = findHeading(before.state.pages[fixture.homePageId], fixture.heroId)?.heading ?? fixture.heading;
    const frame = preview(win);
    const selectHero = () =>
      undisturbed(ctx, 'selecting the hero', async () => {
        for (let i = 0; i < 4 && (await heroChip(win).count()); i++) await win.keyboard.press('Escape');
        await frame
          .locator('html')
          .evaluate(() => (globalThis as unknown as { scrollTo(o: object): void }).scrollTo({ top: 0, behavior: 'instant' }));
        await frame.getByRole('heading', { name: shownHeading, exact: true, level: 1 }).first().click({ timeout: 15_000 });
        await heroChip(win).waitFor({ timeout: 15_000 });
      });
    await settledAgain(ctx);
    await selectHero();
    const periodMs = await framePeriod(win);
    expect(Number.isFinite(periodMs) && periodMs > 0, 'the editor drew no frames at rest');
    await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
    await settledAgain(ctx);
    await ctx.mark('scenario.start', { scenario: 'drag', periodMs });
    const initial = await homeRoots(win, fixture.homePageId);
    /** One attempt at the drag, checked; it returns when it let go. */
    const once = async (attempt: number, released: { at: number }) => {
      const was = await homeRoots(win, fixture.homePageId);
      const from = was.roots.indexOf(fixture.heroId);
      expect(from >= 0, 'the home hero is not one of the home page’s sections');
      expect(await heroChip(win).count(), `the ${HERO_NAME} is not selected before the drag`);
      await frame
        .locator('html')
        .evaluate(() => (globalThis as unknown as { scrollTo(o: object): void }).scrollTo({ top: 0, behavior: 'instant' }));
      expect((await settledScroll(frame)) === 0, 'the page would not go back to its top before the drag');
      await sleep(500);
      const grip = await selectionGrip(win);
      expect(grip, 'the selection shows no grip to drag it by');
      const v = await win.locator('.canvas-scroll').boundingBox();
      const w = await win.locator('.frame-wrap').boundingBox();
      expect(v && w, 'the canvas has no box');
      const x = w.x + w.width / 2;
      const top = Math.max(v.y, w.y);
      const bottom = Math.min(v.y + v.height, w.y + w.height);
      const path = (x0: number, y0: number, x1: number, y1: number, n: number) =>
        Array.from({ length: n }, (_, i) => ({ x: x0 + ((x1 - x0) * (i + 1)) / n, y: y0 + ((y1 - y0) * (i + 1)) / n }));
      const edgeY = bottom - DRAG_EDGE_INSET;
      const scrollY = () => frame.locator('html').evaluate(() => (globalThis as unknown as { scrollY: number }).scrollY);
      const moves = async (list: Array<{ x: number; y: number }>) => {
        for (const p of list) {
          await input(win.mouse.move(p.x, p.y), 'a pointer move');
          await sleep(STEP_MS);
        }
      };
      await win.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
      await watchFrames(win);
      await ctx.mark('drag.window', { scenario: 'drag', edge: 'start', attempt });
      let shown: { label: string; line: Box | null; scrolled: number };
      let pressed = false;
      try {
        await input(win.mouse.down(), 'the press on the grip');
        pressed = true;
        await moves([
          ...path(grip.x + grip.width / 2, grip.y + grip.height / 2, x, top + 200, DRAG_MOVES.down),
          ...path(x, top + 200, x, edgeY, DRAG_MOVES.toEdge)
        ]);
        // Scrolled while held in the band, not only on the way into it.
        const atEdge = await scrollY();
        await moves(Array.from({ length: DRAG_MOVES.hold }, (_, i) => ({ x: x + (i % 2 ? 1 : -1), y: edgeY })));
        const held = (await scrollY()) - atEdge;
        expect(
          held >= DRAG_MIN_SCROLL,
          `held in the band along the bottom edge, the page scrolled ${held}px, short of ${DRAG_MIN_SCROLL}px`
        );
        await moves(path(x, edgeY, x, (top + bottom) / 2, DRAG_MOVES.back));
        // Long enough for the lists measured where the page now shows to land: the release then drops by them.
        await sleep(400);
        const label = (await win.locator('[data-testid="insert-drop-label"] .what').first().textContent({ timeout: 5_000 })) ?? '';
        const line = await win
          .locator('[data-testid="insert-drop-line"]')
          .first()
          .boundingBox({ timeout: 5_000 })
          .catch(() => null);
        const scrolled = await scrollY();
        shown = { label: label.trim(), line, scrolled };
        released.at = Date.now();
        pressed = false;
        await input(win.mouse.up(), 'the release');
      } finally {
        await ctx.mark('drag.window', { scenario: 'drag', edge: 'end', attempt, ...(await framesSeen(win, periodMs)) });
        // An attempt that failed holding the grip lets it go without a drop, so the next starts with nothing held.
        if (pressed) {
          await win.keyboard.press('Escape').catch(() => undefined);
          await win.mouse.up().catch(() => undefined);
        }
      }
      // The page scrolled under the held pointer, the line showed where the drop goes, inside what the canvas shows, and
      // the release moved the hero there, as one change.
      expect(
        shown.scrolled >= DRAG_MIN_SCROLL,
        `held at the bottom edge, the page scrolled ${shown.scrolled}px, short of ${DRAG_MIN_SCROLL}px`
      );
      expect(shown.line, 'no drop line showed where the drag was let go');
      expect(
        shown.line.y >= top - 1 && shown.line.y + shown.line.height <= bottom + 1,
        `the drop line (${Math.round(shown.line.y)}) was outside the canvas (${Math.round(top)}–${Math.round(bottom)})`
      );
      const lead = `${HERO_NAME} after `;
      expect(shown.label.startsWith(lead), `the drag said “${shown.label}” as it was let go, not where the ${HERO_NAME} would go`);
      let now = was;
      for (let i = 0; i < 100 && now.revision === was.revision; i++) {
        await sleep(100);
        now = await homeRoots(win, fixture.homePageId);
      }
      expect(now.revision === was.revision + 1, `the drop left the project at revision ${now.revision}, not ${was.revision + 1}`);
      const to = now.roots.indexOf(fixture.heroId);
      expect(to >= from + 2, `the ${HERO_NAME} went from section ${from + 1} to ${to + 1}, not down the page where the scroll took it`);
      expect(
        now.names[to - 1] === shown.label.slice(lead.length),
        `the ${HERO_NAME} landed after ${now.names[to - 1]}, not after ${shown.label.slice(lead.length)} as the drag said`
      );
      const others = (roots: string[]) => roots.filter((id) => id !== fixture.heroId).join();
      expect(others(now.roots) === others(was.roots), 'the drop moved or changed other sections of the home page');
    };
    // Done again when the preview loaded a page or the project was read from disk before the release (see WINDOW_TRIES),
    // from the project as the first attempt found it. What the drop's own save sets off afterwards is the drag's.
    for (let attempt = 1; ; attempt++) {
      const t0 = Date.now() - 100;
      const released = { at: Infinity };
      let failed: unknown = null;
      try {
        await once(attempt, released);
      } catch (e) {
        failed = e;
      }
      await sleep(500);
      if (!reloadedIn(await ctx.waitTrace(() => true, 0), t0, Math.min(released.at, Date.now()))) {
        if (failed) throw failed;
        break;
      }
      if (attempt >= WINDOW_TRIES)
        throw new Error(`the preview reloaded during the drag ${WINDOW_TRIES} times (the project’s files kept changing on disk)`);
      await settledAgain(ctx);
      if ((await homeRoots(win, fixture.homePageId)).roots.join() !== initial.roots.join()) {
        await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.undo());
        for (let i = 0; (await homeRoots(win, fixture.homePageId)).roots.join() !== initial.roots.join(); i++) {
          expect(i < 100, 'an undo did not put the hero back before the drag was done again');
          await sleep(100);
        }
        await settledAgain(ctx);
      }
      await selectHero();
    }
    await sleep(ctx.settleMs);
    await ctx.mark('scenario.end', { scenario: 'drag' });
    await ctx.waitTrace(
      (t) => !!t.first('scenario.end', forScenario('drag', 'renderer')) && !!t.first('scenario.end', forScenario('drag', 'main'))
    );
  },
  measure(trace) {
    const m = new Collector();
    const begin = m.need('scenario.start (renderer)', trace.first('scenario.start', forScenario('drag', 'renderer')));
    const period = begin?.attrs?.periodMs;
    if (typeof period === 'number') m.ms('drag.framePeriodMs', period);
    else m.need('scenario.start (renderer, with the frame period)', undefined);
    // The last attempt: any before it had a reload during it, and was done again.
    const starts = trace.all('drag.window', atDrag('start'));
    const lastAttempt = Math.max(...starts.map((r) => (typeof r.attrs?.attempt === 'number' ? r.attrs.attempt : 0)));
    const start = m.need(
      'drag.window start',
      starts.find((r) => (typeof r.attrs?.attempt === 'number' ? r.attrs.attempt : 0) === lastAttempt)
    );
    const end = m.need('drag.window end', start && trace.first('drag.window', atDrag('end', start.attrs?.attempt as number)));
    if (!start || !end) return m;
    const gained = (name: string) => counter(end, name) - counter(start, name);
    m.since('drag.ms', start, end);
    m.count('drag.canvasRenders', gained('canvas.renders'));
    m.count('drag.dropShows', gained('canvas.dropShows'));
    m.count('drag.measures', gained('canvas.dropMeasures'));
    m.count('drag.listsMeasured', gained('canvas.dropMeasured'));
    m.count('drag.scrollSteps', gained('canvas.dropScrolls'));
    commits(m, trace, 'drag.rendererCommits', start, end);
    if (trackless(start) || trackless(end)) m.need('drag.renders (the editor did not count component renders)', undefined);
    else m.count('drag.renders', gained('react.renders'));
    // Each measure of the page's lists, from asking to the last batch's answer.
    const measured = trace.all('canvas.dropMeasure', inProc('renderer'), start.t, end.t);
    if (!measured.length) m.need('canvas.dropMeasure (no list measured in the drag)', undefined);
    else m.ms('drag.measureMs', median(measured.map((r) => (typeof r.attrs?.ms === 'number' ? r.attrs.ms : NaN))));
    for (const k of ['frames', 'droppedFrames', 'longTasks'] as const) {
      const v = end.attrs?.[k];
      if (typeof v === 'number') m.count(`drag.${k}`, v);
      else m.need(`drag.${k} (the frame watch)`, undefined);
    }
    const frames = end.attrs?.frames;
    if (typeof frames === 'number' && typeof period === 'number' && frames < (end.t - start.t) / period / 2)
      m.need(`drag.frames (the frame watch saw ${frames} frames in ${Math.round(end.t - start.t)} ms)`, undefined);
    // The editor's mean frame time over the drag: what a dropped frame or a long one adds to the period.
    if (typeof frames === 'number' && frames > 0) m.ms('drag.frameMs', (end.t - start.t) / frames);
    for (const k of ['longTaskMs', 'longestFrameMs'] as const) {
      const v = end.attrs?.[k];
      if (typeof v === 'number') m.ms(`drag.${k}`, v);
      else m.need(`drag.${k} (the frame watch)`, undefined);
    }
    return m;
  }
};

// ---------------------------------------------------------------------------
// colour
// ---------------------------------------------------------------------------

/** `colour`'s hue drag, one step every STEP_MS. */
export const COLOUR_STEPS = 60;
/** Aim 5° apart, at whole pixels of the slider. Predict the colours from the starting channels, independently
 * of what the picker reports. A change of hue keeps the brightest and darkest channels' values. */
export function colourPath(start: string, rail: Pick<Box, 'x' | 'width'>) {
  const channels = [1, 3, 5].map((i) => parseInt(start.slice(i, i + 2), 16));
  const high = Math.max(...channels),
    low = Math.min(...channels);
  return Array.from({ length: COLOUR_STEPS }, (_, i) => {
    const x = Math.max(Math.ceil(rail.x), Math.round(rail.x + (rail.width * i * 5) / 360));
    const hue = Math.round((360 * (x - rail.x)) / rail.width);
    const rgb = [0, 240, 120].map((offset) => {
      const h = (hue + offset) % 360;
      const weight = Math.max(0, Math.min(1, (120 - Math.min(h, 360 - h)) / 60));
      return Math.round(low + (high - low) * weight)
        .toString(16)
        .padStart(2, '0');
    });
    return { x, hue, hex: '#' + rgb.join('') };
  });
}
/** A six-digit hex as the browser reports a computed colour. */
const rgbOf = (hex: string) => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`;

/** The editor's mark for one point of `colour`'s window, in one attempt (any attempt without one). */
const atColour =
  (point: 'start' | 'release' | 'settled', attempt?: number, proc: 'main' | 'renderer' = 'renderer') =>
  (r: PerfRecord): boolean =>
    r.proc === proc &&
    r.attrs?.scenario === 'colour' &&
    r.attrs?.point === point &&
    (attempt === undefined || r.attrs?.attempt === attempt);

/** The most spans of `spans` running at once. */
export function deepest(spans: PerfRecord[]): number {
  const edges = spans.flatMap((r) => [
    { t: r.t - (r.ms ?? 0), d: 1 },
    { t: r.t, d: -1 }
  ]);
  // An end before a start at the same time: one that ends as another starts was not running beside it.
  edges.sort((a, b) => a.t - b.t || a.d - b.d);
  let now = 0;
  let most = 0;
  for (const e of edges) most = Math.max(most, (now += e.d));
  return most;
}

const BRAND = 'color.brand';

export const colour: Scenario = {
  name: 'colour',
  after: 'open',
  description:
    'In Site styles, drag the Brand color’s hue slider around the hue circle and let go, until the preview shows the last color picked; check it is saved as one step that one undo takes back.',
  async run(ctx) {
    const { win, projectDir } = ctx;
    const frame = preview(win);
    await showDockView(win, 'styles');
    await win.locator('#site-styles-row-tok-basics').click();
    const brand = win.locator('#site-styles-panel-tok-basics [data-ss-row]').first();
    await brand.locator('button.color-pick').click();
    const pop = win.locator('.color-pop');
    const picker = pop.locator('input.color-pop-hex');
    const slider = pop.getByRole('slider', { name: 'Hue' });
    await slider.waitFor({ timeout: 15000 });
    const cta = () =>
      frame
        .locator('.so-btn--primary')
        .first()
        .evaluate(
          (el) =>
            (globalThis as unknown as { getComputedStyle(e: unknown): { backgroundColor: string } }).getComputedStyle(el).backgroundColor
        );
    await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
    await settledAgain(ctx);
    await ctx.mark('scenario.start', { scenario: 'colour' });
    // Never done again on a reload: the drag's own saves can set one off, and that is the drag's cost.
    await (async (attempt: number) => {
      const was = await snapshotOf(win);
      expect(was, 'no project is open');
      const wasValue = was.state.tokens.overrides[BRAND];
      const wasSteps = was.history.entries.length;
      const wasPaint = await cta();
      const start = (await picker.inputValue()).trim().toLowerCase();
      expect(
        /^#[0-9a-f]{6}$/.test(start) && wasPaint === rgbOf(start),
        `the Brand picker starts at ${start} and the button at ${wasPaint}`
      );
      const rail = await slider.boundingBox();
      expect(rail, 'the Brand picker has no hue slider');
      const path = colourPath(start, rail);
      expect(new Set(path.map((p) => p.hex)).size === COLOUR_STEPS, 'the hue drag would not pick a different colour at every step');
      const last = path[path.length - 1].hex;
      expect(wasPaint !== rgbOf(last), `the preview already shows ${last} before the drag`);
      const y = rail.y + rail.height / 2;
      await win.mouse.move(path[0].x, y);
      await ctx.mark('colour.window', { scenario: 'colour', point: 'start', attempt });
      await input(win.mouse.down(), 'a press on the hue slider');
      try {
        for (const step of path.slice(1)) {
          await sleep(STEP_MS);
          await input(win.mouse.move(step.x, y), 'a step of the hue slider');
        }
        await sleep(STEP_MS);
      } finally {
        await input(win.mouse.up(), 'the picker let go');
      }
      await ctx.mark('colour.window', { scenario: 'colour', point: 'release', attempt });
      // Settled: the last colour picked saved and on the page, every save landed, the revision still.
      const deadline = Date.now() + 120_000;
      let at = was.revision;
      for (;;) {
        const s = await snapshotOf(win);
        expect(s, 'the project closed during the colour drag');
        const saving =
          (await win
            .locator('.toolbar .save-state')
            .innerText()
            .catch(() => '')) !== 'Saved';
        if (!saving && s.revision === at && s.state.tokens.overrides[BRAND] === last && (await cta()) === rgbOf(last)) break;
        at = s.revision;
        expect(
          Date.now() < deadline,
          `two minutes after the picker was let go, the project holds ${String(s.state.tokens.overrides[BRAND])} at revision ${s.revision}, not ${last}`
        );
        await sleep(100);
      }
      await ctx.mark('colour.window', { scenario: 'colour', point: 'settled', attempt, revision: at });
      const after = await snapshotOf(win);
      expect(after, 'the project closed during the colour drag');
      expect(
        after.state.tokens.overrides[BRAND] === last,
        `the project holds ${String(after.state.tokens.overrides[BRAND])}, not the last color picked (${last})`
      );
      expect(
        (await slider.getAttribute('aria-valuenow')) === String(path[path.length - 1].hue),
        'the hue slider did not reach the final step'
      );
      expect(
        (await picker.inputValue()).trim().toLowerCase() === last,
        `the picker shows ${await picker.inputValue()}, not the last color picked (${last})`
      );
      const onDisk = JSON.parse(readFileSync(join(projectDir, 'siteorigin', 'tokens.json'), 'utf8')) as {
        overrides?: Record<string, unknown>;
      };
      expect(onDisk.overrides?.[BRAND] === last, `tokens.json on disk holds ${String(onDisk.overrides?.[BRAND])}, not ${last}`);
      expect(
        after.history.entries.length === wasSteps + 1,
        `the drag made ${after.history.entries.length - wasSteps} steps in History, not one`
      );
      // Not timed: one undo takes the whole drag back, in the project and on the page.
      await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.undo());
      for (let i = 0; ; i++) {
        const s = await snapshotOf(win);
        expect(s, 'the project closed after the colour drag');
        if (s.state.tokens.overrides[BRAND] === wasValue && (await cta()) === wasPaint) break;
        expect(
          i < 300,
          `one undo left ${String(s.state.tokens.overrides[BRAND])} and the preview at ${await cta()}, not the color before the drag (${String(wasValue)}, ${wasPaint})`
        );
        await sleep(100);
      }
    })(1);
    await sleep(ctx.settleMs);
    await ctx.mark('scenario.end', { scenario: 'colour' });
    await ctx.waitTrace(
      (t) => !!t.first('scenario.end', forScenario('colour', 'renderer')) && !!t.first('scenario.end', forScenario('colour', 'main'))
    );
  },
  measure(trace) {
    const m = new Collector();
    const starts = trace.all('colour.window', atColour('start'));
    const lastAttempt = Math.max(...starts.map((r) => (typeof r.attrs?.attempt === 'number' ? r.attrs.attempt : 0)));
    const start = m.need(
      'colour.window start',
      starts.find((r) => (typeof r.attrs?.attempt === 'number' ? r.attrs.attempt : 0) === lastAttempt)
    );
    const attempt = start?.attrs?.attempt as number;
    const release = m.need('colour.window release', start && trace.first('colour.window', atColour('release', attempt)));
    const settled = m.need('colour.window settled', start && trace.first('colour.window', atColour('settled', attempt)));
    if (!start || !release || !settled) return m;
    const revision = settled.attrs?.revision;
    m.since('colour.dragMs', start, release);
    // Every edit the main process took in, from the drag's first step until everything settled.
    const applies = trace.all('controller.apply', inProc('main'), start.t, settled.t);
    if (!applies.length) m.need('controller.apply (no edit in the colour drag)', undefined);
    m.count('colour.applies', applies.length);
    const during = applies.filter((r) => r.t - (r.ms ?? 0) <= release.t).length;
    // The page follows the picker while it is held: a drag saved only once let go shows nothing as it is dragged.
    if (applies.length && !during)
      m.need('controller.apply begun before the picker was let go (the drag was saved only once it ended)', undefined);
    m.count('colour.appliesPerSecond', Math.round((during / ((release.t - start.t) / 1000)) * 10) / 10);
    m.count('colour.queueDeepest', deepest(applies));
    // The main process's own counters across the window: the edits overlap, and each span's would count the others'.
    const mainStart = m.need('colour.window start (main)', trace.first('colour.window', atColour('start', attempt, 'main')));
    const mainSettled = m.need('colour.window settled (main)', trace.first('colour.window', atColour('settled', attempt, 'main')));
    for (const [name, c] of [
      ['durableWrites', 'fs.durableWrites'],
      ['fsyncs', 'fs.fsyncs'],
      ['fileWrites', 'fs.writes']
    ] as const)
      if (mainStart && mainSettled) m.count(`colour.${name}`, counter(mainSettled, c) - counter(mainStart, c));
    const lastApply = applies[applies.length - 1];
    if (lastApply) m.ms('colour.lastSaveMs', Math.max(0, lastApply.t - release.t));
    // From the picker let go to the preview showing the project as it settled.
    const shown = m.need(
      'canvas.revisionApplied (the settled revision)',
      typeof revision === 'number' ? trace.first('canvas.revisionApplied', atRevision(revision), start.t) : undefined
    );
    if (shown) m.ms('colour.settleMs', Math.max(0, shown.t - release.t));
    m.count('colour.previewUpdates', trace.all('canvas.revisionApplied', inProc('renderer'), start.t, settled.t).length);
    const sent = trace.all('controller.snapshotSent', inProc('main'), start.t, settled.t);
    m.count('colour.snapshotsSent', sent.length);
    bytesSent(m, 'colour.snapshotBytes', sent);
    commits(m, trace, 'colour.rendererCommits', start, settled);
    m.ms('colour.mainStallMax', stallMax(trace, start, settled));
    return m;
  }
};

// ---------------------------------------------------------------------------
// inspectorPreview
// ---------------------------------------------------------------------------

/** What `inspectorPreview` types over the home hero's Heading, one key at a time, with the iteration after it. */
export const TYPED_PREVIEW_HEADING = 'Typed preview';
/** The time between two keys as `inspectorPreview` types: a quick typist's. */
export const TYPE_KEY_MS = 100;
/**
 * The style controls `inspectorPreview` changes on the home hero's Heading part, each to a site style the hero's heading
 * does not show (its metric's name, the control's `data-prop`, the option chosen, and the computed values compared).
 */
export const STYLE_PICKS = [
  { metric: 'colour', prop: 'color', option: 'token:color.accent', reads: ['color'] },
  {
    metric: 'textStyle',
    prop: 'textStyle',
    option: 'token:text.h3',
    reads: ['fontSize', 'fontFamily', 'lineHeight', 'fontWeight', 'letterSpacing', 'textTransform']
  }
] as const;
/** The parts of `inspectorPreview`, in the order it does them. */
export const PREVIEW_PARTS = ['type', ...STYLE_PICKS.map((p) => p.metric)] as const;

/** Whitespace folded, as the page lays text out: what a heading shows. */
const shownText = (s: string) => s.replace(/\s+/g, ' ').trim();

/** One change the preview frame painted on the hero's heading: when the frame showing it was drawn, and what it showed. */
interface HeadingSample {
  t: number;
  text: string;
  color: string;
  fontSize: string;
  fontFamily: string;
  lineHeight: string;
  fontWeight: string;
  letterSpacing: string;
  textTransform: string;
}

/**
 * In the preview frame: watch the home hero's heading and note each change of its text or of the styles a pick reads,
 * at the end of the first frame drawn with it (a message posted from the animation callback that saw it runs once the
 * frame is drawn). Read once a frame, so whatever shows it (the page's own update, or a preview laid over it) is seen
 * the same way. `__soHeadingWatch.samples` holds them; `stop()` ends the watch. A script rather than a function: the
 * runner's transform would name its inner functions with a helper the page does not have.
 */
const WATCH_HEADING = (sel: string) => `(() => {
  const sel = ${JSON.stringify(sel)};
  globalThis.__soHeadingWatch?.stop();
  const read = () => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const s = getComputedStyle(el);
    return { text: (el.textContent ?? '').replace(/\\s+/g, ' ').trim(), color: s.color, fontSize: s.fontSize, fontFamily: s.fontFamily, lineHeight: s.lineHeight, fontWeight: s.fontWeight, letterSpacing: s.letterSpacing, textTransform: s.textTransform };
  };
  const samples = [];
  const initial = read();
  let last = JSON.stringify(initial);
  let on = true;
  const tick = () => {
    if (!on) return;
    const now = read();
    const key = JSON.stringify(now);
    if (key !== last && now) {
      last = key;
      const ch = new MessageChannel();
      ch.port1.onmessage = () => samples.push({ t: performance.timeOrigin + performance.now(), ...now });
      ch.port2.postMessage(0);
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  globalThis.__soHeadingWatch = { samples, initial, stop: () => void (on = false) };
  return initial;
})()`;

/**
 * In the editor's page, ahead of the editor's own listeners: mark each key pressed and each style control changed in
 * the Inspector at the moment the event happened (`inspectorPreview.input`), while `__soInspectorInput` names the part.
 */
const WATCH_INSPECTOR_INPUT = `(() => {
  if (globalThis.__soInspectorWatched) return;
  globalThis.__soInspectorWatched = true;
  globalThis.__soInspectorKeys = 0;
  const inInspector = (e) => !!e.target?.closest?.('#dock-panel-inspect');
  document.addEventListener('keydown', (e) => {
    const part = globalThis.__soInspectorInput;
    if (part !== 'type' || !e.isTrusted || !inInspector(e)) return;
    const kind = e.key === 'Tab' ? 'tab' : e.key.length === 1 ? 'key' : null;
    if (!kind) return;
    globalThis.__siteoriginPerf?.mark('inspectorPreview.input', { part, kind, i: kind === 'key' ? ++globalThis.__soInspectorKeys : 0 }, performance.timeOrigin + e.timeStamp);
  }, true);
  document.addEventListener('change', (e) => {
    const part = globalThis.__soInspectorInput;
    const row = e.target?.closest?.('#dock-panel-inspect [data-prop]');
    if (!part || part === 'type' || !row) return;
    globalThis.__siteoriginPerf?.mark('inspectorPreview.input', { part, kind: 'style', prop: row.getAttribute('data-prop') }, performance.timeOrigin + e.timeStamp);
  }, true);
})()`;

/** Mark in the editor at a time of its own (the frame's clock is the same epoch clock: src/shared/perf.ts). */
async function markAt(win: Page, name: string, attrs: PerfAttrs, at: number) {
  await win.evaluate(
    (a) =>
      (globalThis as unknown as { __siteoriginPerf?: { mark(n: string, at?: PerfAttrs, t?: number): void } }).__siteoriginPerf?.mark(
        a.name,
        a.attrs,
        a.at
      ),
    { name, attrs, at }
  );
}

/** The site style a node's part follows for `prop` at All sizes (`overrides[part].base[prop].token`), if any. */
export function partStyle(doc: unknown, nodeId: string, part: string, prop: string): string | undefined {
  const stack: unknown[] = [doc];
  while (stack.length) {
    const v = stack.pop();
    if (!v || typeof v !== 'object') continue;
    const node = v as { id?: unknown; overrides?: Record<string, { base?: Record<string, unknown> }> };
    if (node.id === nodeId && node.overrides) {
      const value = node.overrides[part]?.base?.[prop];
      return value && typeof value === 'object' && typeof (value as { token?: unknown }).token === 'string'
        ? (value as { token: string }).token
        : undefined;
    }
    for (const child of Array.isArray(v) ? v : Object.values(v)) stack.push(child);
  }
  return undefined;
}

export const inspectorPreview: Scenario = {
  name: 'inspectorPreview',
  after: 'open',
  description:
    'With the home hero selected, type a new Heading in the Inspector one key at a time and leave the field, then set its Heading part’s Color and Text style to site styles it does not show; time each key and each change to the preview frame first drawing it, and each to the preview showing it saved.',
  async run(ctx) {
    const { win, fixture, projectDir } = ctx;
    const frame = preview(win);
    const sel = `[data-so-node="${fixture.heroId}"][data-so-code] .hero__heading`;
    const before = await snapshotOf(win);
    expect(before, 'no project is open');
    // Choosing what to edit is not timed.
    const hero = win.getByRole('treeitem', { name: 'Split hero' }).first();
    if (!(await hero.isVisible())) await win.getByRole('button', { name: 'Layers', exact: true }).first().click();
    await hero.click();
    await showRailView(win, 'inspect');
    const inspector = win.locator('#dock-panel-inspect');
    const field = inspector.getByRole('textbox', { name: 'Heading', exact: true }).first();
    await field.waitFor({ timeout: 15_000 });
    await frame.locator(sel).first().waitFor({ timeout: 30_000 });
    await win.evaluate(WATCH_INSPECTOR_INPUT);
    await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
    await settledAgain(ctx);
    await ctx.mark('scenario.start', { scenario: 'inspectorPreview' });

    /** Watch the heading in the frame; what it shows now. */
    const watch = async () => (await frame.locator('html').evaluate(WATCH_HEADING(sel))) as Omit<HeadingSample, 't'> | null;
    /** End the watch: every change it saw. */
    const watched = async () =>
      (await frame.locator('html').evaluate(() => {
        const w = (globalThis as unknown as { __soHeadingWatch?: { samples: unknown[]; stop(): void } }).__soHeadingWatch;
        w?.stop();
        return w?.samples ?? [];
      })) as HeadingSample[];
    /** Until the project is at `target` and the canvas has shown it, and nothing is being saved. */
    const landed = async (target: number, what: string) => {
      await ctx.waitTrace((t) => !!t.first('canvas.revisionApplied', atRevision(target)), 60_000);
      const s = await snapshotOf(win);
      expect(s && s.revision === target, `${what} left the project at revision ${s?.revision}, not ${target}`);
      return s;
    };

    // Typing: every key over the selected heading, then the field left, which saves it.
    const heading = `${TYPED_PREVIEW_HEADING} ${ctx.iteration}`;
    const was = await watch();
    expect(was, 'the preview does not show the home hero’s heading');
    expect(!heading.startsWith(was.text.slice(0, 1)), `the hero’s heading already starts as the typed one does (${was.text.slice(0, 20)})`);
    await field.click();
    await win.keyboard.press('ControlOrMeta+A');
    await win.evaluate(() => void ((globalThis as unknown as { __soInspectorInput?: string }).__soInspectorInput = 'type'));
    await win.keyboard.type(heading, { delay: TYPE_KEY_MS });
    await win.keyboard.press('Tab');
    await win.evaluate(() => void ((globalThis as unknown as { __soInspectorInput?: string }).__soInspectorInput = undefined));
    const typedRevision = before.revision + 1;
    await frame.locator(sel).filter({ hasText: heading }).first().waitFor({ timeout: 60_000 });
    const typed = await landed(typedRevision, 'typing the heading');
    expect(
      findHeading(typed.state.pages[fixture.homePageId], fixture.heroId)?.heading === heading,
      'the project does not hold the typed heading on the home hero'
    );
    const doc = join(projectDir, 'siteorigin', 'pages', `${fixture.homePageId}.json`);
    expect(
      findHeading(JSON.parse(readFileSync(doc, 'utf8')) as unknown, fixture.heroId)?.heading === heading,
      'the home page’s document on disk does not hold the typed heading'
    );
    await sleep(500);
    const typeSamples = await watched();
    // Never anything but the heading as it was or part of what was typed, ending on what was saved: a preview of the
    // typing that showed something else, or stayed after the save, would be seen here.
    const full = shownText(heading);
    for (const s of typeSamples)
      expect(
        s.text === was.text || (s.text.length > 0 && full.startsWith(s.text)),
        `the preview showed “${s.text.slice(0, 40)}” while “${full}” was typed`
      );
    // Typing only adds: once the frame shows what was typed, it never goes back to less of it, or to the old heading.
    typeSamples.forEach((s, i) => {
      const before = typeSamples[i - 1];
      if (before && before.text !== was.text)
        expect(
          s.text !== was.text && s.text.length >= before.text.length,
          `the preview went back from “${before.text.slice(0, 40)}” to “${s.text.slice(0, 40)}” while “${full}” was typed`
        );
    });
    expect(typeSamples.length > 0 && typeSamples[typeSamples.length - 1].text === full, 'the preview did not end on the saved heading');
    for (const s of typeSamples)
      await markAt(win, 'inspectorPreview.frame', { part: 'type', shows: s.text === was.text ? 0 : s.text.length }, s.t);
    await ctx.mark('inspectorPreview.part', { part: 'type', revision: typedRevision });

    // Styles: the Heading part's controls, each set to a site style it does not show.
    const styleHead = inspector.locator('button.section-head', { hasText: /^Style/ }).first();
    if ((await styleHead.getAttribute('aria-expanded')) === 'false') await styleHead.click();
    const partSelect = inspector.locator(`[id="${fixture.heroId}-style-part"]`);
    await partSelect.waitFor({ timeout: 15_000 });
    await partSelect.selectOption('heading');
    let revision = typedRevision;
    for (const pick of STYLE_PICKS) {
      const control = inspector.locator(`[data-prop="${pick.prop}"] select`).first();
      await control.waitFor({ timeout: 15_000 });
      // Opening the section and choosing the part save the workspace 300 ms later: before the change, not in it.
      await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
      const from = await watch();
      expect(from, 'the preview does not show the home hero’s heading');
      await win.evaluate((p) => void ((globalThis as unknown as { __soInspectorInput?: string }).__soInspectorInput = p), pick.metric);
      await control.selectOption(pick.option);
      await win.evaluate(() => void ((globalThis as unknown as { __soInspectorInput?: string }).__soInspectorInput = undefined));
      revision++;
      const after = await landed(revision, `setting the heading’s ${pick.metric}`);
      const token = pick.option.slice('token:'.length);
      expect(
        partStyle(after.state.pages[fixture.homePageId], fixture.heroId, 'heading', pick.prop) === token,
        `the project does not hold ${token} as the hero’s heading ${pick.metric}`
      );
      expect(
        partStyle(JSON.parse(readFileSync(doc, 'utf8')) as unknown, fixture.heroId, 'heading', pick.prop) === token,
        `the home page’s document on disk does not hold ${token} as the hero’s heading ${pick.metric}`
      );
      // The saved value is read from the page's own stylesheet: any style the editor showed before the save has gone by
      // then (or the save never replaced it), and the frame is watched a while after, so a step back would be seen.
      const overlay = () => frame.locator('style[data-so-style-preview], [data-so-sp]').count();
      for (const until = Date.now() + 3000; (await overlay()) && Date.now() < until;) await sleep(50);
      expect(
        (await overlay()) === 0,
        `the style shown before the save of the heading’s ${pick.metric} is still on the page 3 s after the save`
      );
      await sleep(300);
      const samples = await watched();
      const read = (s: Omit<HeadingSample, 't'>) => pick.reads.map((k) => s[k]).join('|');
      const settled = (await frame
        .locator(sel)
        .first()
        .evaluate(
          (el, reads) => {
            const s = (globalThis as unknown as { getComputedStyle(e: unknown): Record<string, string> }).getComputedStyle(el);
            return reads.map((k) => s[k]).join('|');
          },
          [...pick.reads]
        )) as string;
      expect(settled !== read(from), `the preview’s heading still shows the ${pick.metric} it had before (${settled})`);
      // Only ever the value before and the value saved: a preview of the change that showed anything else, or a value
      // the save then replaced, would be seen here.
      const relevant = samples.filter((s, i) => read(s) !== (i ? read(samples[i - 1]) : read(from)));
      for (const s of relevant)
        expect(
          read(s) === read(from) || read(s) === settled,
          `the preview showed ${read(s)} for the heading’s ${pick.metric}, neither ${read(from)} nor the saved ${settled}`
        );
      // Once the frame shows the change it never goes back to the value before: a preview that stepped aside before the
      // save was shown would be seen here.
      const firstNew = relevant.findIndex((s) => read(s) === settled);
      expect(
        firstNew < 0 || relevant.slice(firstNew).every((s) => read(s) === settled),
        `the preview went back to ${read(from)} for the heading’s ${pick.metric} after showing ${settled}`
      );
      for (const s of relevant) await markAt(win, 'inspectorPreview.frame', { part: pick.metric, shows: read(s) === settled ? 1 : 0 }, s.t);
      await ctx.mark('inspectorPreview.part', { part: pick.metric, revision });
    }
    await sleep(ctx.settleMs);
    await ctx.mark('scenario.end', { scenario: 'inspectorPreview' });
    await ctx.waitTrace(
      (t) =>
        !!t.first('scenario.end', forScenario('inspectorPreview', 'renderer')) &&
        !!t.first('scenario.end', forScenario('inspectorPreview', 'main'))
    );
  },
  measure: (trace) => measureInspectorPreview(trace)
};

/** The metrics of `inspectorPreview`, from its input marks, the frames it saw drawn and the revisions its parts made. */
export function measureInspectorPreview(trace: Trace): Collector {
  const m = new Collector();
  const start = m.need('scenario.start (renderer)', trace.first('scenario.start', forScenario('inspectorPreview', 'renderer')));
  const end = m.need('scenario.end (renderer)', trace.first('scenario.end', forScenario('inspectorPreview', 'renderer')));
  if (!start || !end) return m;
  const ofPart = (name: string, part: string) =>
    trace.all(name, (r) => r.proc === 'renderer' && r.attrs?.part === part).sort((a, b) => a.t - b.t);
  const partMark = (part: string) =>
    m.need(
      `inspectorPreview.part ${part}`,
      trace.first('inspectorPreview.part', (r) => r.proc === 'renderer' && r.attrs?.part === part, start.t)
    );
  /** The end of the first frame at or after `from` that showed at least `shows`. */
  const shownAfter = (frames: PerfRecord[], from: PerfRecord, shows: number) =>
    frames.find((f) => f.t >= from.t && typeof f.attrs?.shows === 'number' && f.attrs.shows >= shows);
  const savedAt = (revision: unknown, from: PerfRecord) =>
    typeof revision === 'number' ? trace.first('canvas.revisionApplied', atRevision(revision), from.t) : undefined;

  // Typing: each key to the frame first drawn with the text typed up to it.
  const inputs = ofPart('inspectorPreview.input', 'type');
  const keys = inputs.filter((r) => r.attrs?.kind === 'key').sort((a, b) => (a.attrs!.i as number) - (b.attrs!.i as number));
  const tab = m.need(
    'inspectorPreview.input tab',
    inputs.find((r) => r.attrs?.kind === 'tab')
  );
  const typedFrames = ofPart('inspectorPreview.frame', 'type');
  const typedPart = partMark('type');
  if (!keys.length) m.need('inspectorPreview.input key', undefined);
  const lags: number[] = [];
  keys.forEach((k, n) => {
    const shown = m.need(`inspectorPreview.frame showing key ${n + 1}`, shownAfter(typedFrames, k, n + 1));
    if (shown) lags.push(shown.t - k.t);
  });
  if (keys.length && lags.length === keys.length) {
    m.ms('inspectorPreview.typeFirstShown', lags[0]);
    m.ms('inspectorPreview.typeKeyShown', median(lags));
    m.ms('inspectorPreview.typeLastKeyShown', lags[lags.length - 1]);
  }
  if (tab && typedPart) {
    m.since(
      'inspectorPreview.typeSaved',
      tab,
      m.need('canvas.revisionApplied (the typed heading)', savedAt(typedPart.attrs?.revision, tab))
    );
    const first = keys[0];
    if (first) {
      // What each key cost the editor, from the first key to the field being left.
      const per = (n: number) => Math.round((n / keys.length) * 10) / 10;
      if (trace.first('perf.reactCommitsUncounted'))
        m.need('inspectorPreview.typeCommitsPerKey (the editor could not count React commits)', undefined);
      else m.count('inspectorPreview.typeCommitsPerKey', per(counter(tab, 'react.commits') - counter(first, 'react.commits')));
      m.count('inspectorPreview.typeCanvasRendersPerKey', per(counter(tab, 'canvas.renders') - counter(first, 'canvas.renders')));
      m.count('inspectorPreview.typeSelectorRunsPerKey', per(counter(tab, 'store.selectorRuns') - counter(first, 'store.selectorRuns')));
      m.count('inspectorPreview.typeSnapshotsSent', trace.all('controller.snapshotSent', inProc('main'), first.t, tab.t).length);
    }
  }

  // Styles: each change to the frame first drawn with the value saved, and to the preview showing the save.
  for (const pick of STYLE_PICKS) {
    const input = m.need(
      `inspectorPreview.input ${pick.metric}`,
      ofPart('inspectorPreview.input', pick.metric).find((r) => r.attrs?.kind === 'style')
    );
    const part = partMark(pick.metric);
    if (!input || !part) continue;
    m.since(
      `inspectorPreview.${pick.metric}Shown`,
      input,
      m.need(`inspectorPreview.frame showing the ${pick.metric}`, shownAfter(ofPart('inspectorPreview.frame', pick.metric), input, 1))
    );
    m.since(
      `inspectorPreview.${pick.metric}Saved`,
      input,
      m.need(`canvas.revisionApplied (the ${pick.metric})`, savedAt(part.attrs?.revision, input))
    );
  }
  m.ms('inspectorPreview.mainStallMax', stallMax(trace, start, end));
  return m;
}

// ---------------------------------------------------------------------------
// styleLatency and insertLatency
// ---------------------------------------------------------------------------

/** How many edits of each kind one iteration of `styleLatency` and `insertLatency` times: p95 is the 19th of 20. */
export const LATENCY_SAMPLES = 20;
/** How long the page must go on showing an edit's saved result, with nothing of the editor's laid over it, for it to count. */
export const LATENCY_HOLD_MS = 300;
/** The longest an edit may take to show its saved result on the page: one that takes longer fails the iteration. */
export const LATENCY_SETTLE_MS = 15_000;
/** The most the preview frame's clock may be uncertain against the editor's (half the best ping's round trip, plus 0.5 ms). */
export const LATENCY_CLOCK_MS = 3;
/** The text-only edits `styleLatency` checks rewrite no stylesheet of the preview's. */
export const TEXT_EDITS = 3;
/** What those edits type over the home hero's Heading, with the iteration and the edit's number after it. */
export const LATENCY_HEADING = 'Latency heading';
/** The kinds of edit each scenario times, in the order it does them. */
export const STYLE_LATENCY_KINDS = ['style', 'token'] as const;
export const INSERT_LATENCY_KINDS = ['insert', 'duplicate', 'reorder', 'delete'] as const;
/** The site colours `styleLatency` sets the hero's Heading to, in turn: each sample shows the other one. */
export const LATENCY_STYLE_TOKENS = ['token:color.accent', 'token:color.brand'] as const;

/** What one frame the preview drew showed of an edit: as before it, as saved, or anything else (nothing at all, too). */
export type FrameState = 'old' | 'new' | 'other' | 'missing';
export interface LatencyFrame {
  /** The end of the frame, on the editor's clock. */
  t: number;
  state: FrameState;
  /** Nothing of the editor's (a style shown before its save, a stand-in, a move's copy) is laid over the page. */
  clean: boolean;
}

/**
 * One edit's frames read against its input and the editor's commit of its revision. `firstVisual` is the end of the first
 * frame from the input on that showed the edit (with `anyChange`, anything but the page as it was: a scrub's colours
 * on the way count); `clean` is the first frame from the input on of the run of frames, lasting to the last one read,
 * that showed the saved result with nothing laid over it (null when the last frame did not); `stale` counts the frames drawn from the
 * editor's commit on that did not show the saved result: the page behind the editor, or stepping back from it.
 */
export function frameLatency(
  frames: LatencyFrame[],
  input: number,
  commit: number,
  anyChange = false
): { firstVisual: number | null; clean: number | null; stale: number } {
  const shows = (f: LatencyFrame) => f.state === 'new' || (anyChange && f.state === 'other');
  const firstVisual = frames.find((f) => f.t >= input && shows(f))?.t ?? null;
  let clean: number | null = null;
  for (let i = frames.length - 1; i >= 0 && frames[i].t >= input && frames[i].state === 'new' && frames[i].clean; i--) clean = frames[i].t;
  const stale = frames.filter((f) => f.t >= commit && f.state !== 'new').length;
  return { firstVisual, clean, stale };
}

/** A file's identity and times, which any replacement changes even when it writes the same bytes. */
type FileStamp = string;
/** Every stylesheet the preview's server serves of the project's site styles (generator/index.ts), with its stamp. */
export function devStylesheets(projectDir: string): Map<string, FileStamp> {
  const root = join(projectDir, '.siteorigin', 'cache', 'dev', ...STYLES_DIR.split('/'));
  const out = new Map<string, FileStamp>();
  const walk = (dir: string) => {
    for (const e of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
      const path = join(dir, e.name);
      if (e.isDirectory()) walk(path);
      else if (e.name.endsWith('.css')) {
        const s = statSync(path, { bigint: true });
        out.set(path, `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`);
      }
    }
  };
  walk(root);
  return out;
}
/** How many stylesheets were written between two looks: added, removed or replaced. */
export function stylesheetRewrites(before: Map<string, FileStamp>, after: Map<string, FileStamp>): number {
  let n = 0;
  for (const [path, stamp] of after) if (before.get(path) !== stamp) n++;
  for (const path of before.keys()) if (!after.has(path)) n++;
  return n;
}

/**
 * In the editor's page: the time of the next event of a kind (`__soLatencyArm`: its type, and for a key its `key`, in
 * either case: a letter pressed with ⌘ comes as the capital Playwright names), at
 * the moment it happened (`performance.timeOrigin + e.timeStamp`, the editor's clock), into `__soLatencyInput`. Ahead of
 * the editor's own listeners. A script rather than a function: the runner's transform would name its inner functions
 * with a helper the page does not have.
 */
const WATCH_LATENCY_INPUT = `(() => {
  if (globalThis.__soLatencyInputWatched) return;
  globalThis.__soLatencyInputWatched = true;
  const take = (e) => {
    const arm = globalThis.__soLatencyArm;
    if (!arm || arm.type !== e.type || (arm.key && arm.key.toLowerCase() !== String(e.key).toLowerCase())) return;
    globalThis.__soLatencyArm = null;
    globalThis.__soLatencyInput = performance.timeOrigin + e.timeStamp;
  };
  for (const type of ['keydown', 'pointerdown', 'pointerup', 'click', 'change']) document.addEventListener(type, take, true);
})()`;

/**
 * In the editor's page: the preview frame's clock against the editor's. Each ping posts a port to the frame, which
 * answers with its `performance.now()` and the page it is (see ANSWER_CLOCK); the frame's time lies between the editor's
 * times of sending and hearing back, so the best of the pings gives the offset to add to the frame's times, to within
 * half its round trip. `pages` says how many pages answered: each has a clock of its own, so it must be one.
 */
const CLOCK_PINGS = 20;
const PING_CLOCK = `(async () => {
  const frame = document.querySelector('.frame-box iframe');
  if (!frame || !frame.contentWindow) return null;
  let best = null;
  const pages = new Set();
  for (let i = 0; i < ${CLOCK_PINGS}; i++) {
    const ch = new MessageChannel();
    const heard = new Promise((resolve) => {
      ch.port1.onmessage = (e) => resolve(e.data);
      setTimeout(() => resolve(null), 1000);
    });
    const sent = performance.timeOrigin + performance.now();
    frame.contentWindow.postMessage({ soLatencyClock: 1 }, '*', [ch.port2]);
    const at = await heard;
    const back = performance.timeOrigin + performance.now();
    ch.port1.close();
    if (!at || typeof at.now !== 'number') continue;
    pages.add(at.doc);
    if (!best || back - sent < best.rtt) best = { rtt: back - sent, offset: (sent + back) / 2 - at.now, doc: at.doc };
  }
  return best && { ...best, pages: pages.size };
})()`;
/** In the preview frame, once for each page it loads: name the page, and answer the editor's clock pings (see PING_CLOCK). */
const ANSWER_CLOCK = `(() => {
  if (globalThis.__soLatencyDoc) return;
  const doc = Math.random().toString(36).slice(2);
  globalThis.__soLatencyDoc = doc;
  addEventListener('message', (e) => {
    if (e.data && e.data.soLatencyClock === 1 && e.ports[0]) e.ports[0].postMessage({ now: performance.now(), doc });
  });
})()`;

/**
 * In the preview frame: read what `read` (a function's source, returning a string or null) says the page shows once a
 * frame, in the frame's animation callback, and note it with the end of the frame drawn with it, on the frame's own clock:
 * the time a message posted from the callback is taken, which is once the frame's rendering has run, or the start of
 * the next frame if that comes first (each reading keeps its own time, never another's). This is the state the page's
 * document had as each frame was rendered, not the compositor's presentation of it. Every frame is noted, not only
 * changes, as an index into the distinct readings. `keys()` are the readings so far; `take(good, since, ms)`, once the
 * readings at the indices `good` have been every frame noted from `since` on (the frame's clock) for `ms`, ends the
 * watch and hands back what it saw with the page it watched (see ANSWER_CLOCK), and otherwise null, in one step, so no
 * frame falls between the check and the end; a reading still waiting for its frame's end is noted at the call's time.
 * `stop()` ends the watch whatever it saw. It resolves once its first frame is noted, so an
 * edit made after it always has a frame from before it.
 */
const WATCH_LATENCY_FRAMES = (read: string) => `(() => {
  globalThis.__soLatencyWatch?.stop();
  const read = ${read};
  const keys = [];
  const index = new Map();
  const frames = [];
  let pending = [];
  let latest = null;
  const ch = new MessageChannel();
  let first;
  const started = new Promise((resolve) => (first = resolve));
  const note = (t) => {
    for (const k of pending) frames.push([t, k]);
    pending = [];
    if (frames.length) first();
  };
  ch.port1.onmessage = () => note(performance.now());
  let on = true;
  let id = 0;
  const tick = (ts) => {
    if (!on) return;
    // A reading whose message has not been taken by the next frame's start was drawn before it.
    note(ts);
    let key;
    try { key = read(); } catch { key = null; }
    latest = key;
    const s = key === null ? '' : 'v' + key;
    let k = index.get(s);
    if (k === undefined) { k = keys.length; keys.push(s); index.set(s, k); }
    pending.push(k);
    ch.port2.postMessage(0);
    id = requestAnimationFrame(tick);
  };
  id = requestAnimationFrame(tick);
  globalThis.__soLatencyWatch = {
    last: () => latest,
    keys: () => keys.slice(),
    take: (good, since, ms) => {
      note(performance.now());
      let i = frames.length - 1;
      if (i < 0 || !good.includes(frames[i][1])) return null;
      while (i > 0 && frames[i - 1][0] >= since && good.includes(frames[i - 1][1])) i--;
      if (frames[i][0] < since || frames[frames.length - 1][0] - frames[i][0] < ms) return null;
      return globalThis.__soLatencyWatch.stop();
    },
    stop: () => {
      on = false;
      cancelAnimationFrame(id);
      ch.port1.close();
      ch.port2.close();
      return { keys, frames, doc: globalThis.__soLatencyDoc ?? null };
    }
  };
  return started;
})()`;

/** The page's sections, in the order the page shows them (a move's copy where it lands, its original not; an address
 *  wrapping an element of the same address once, but one the page shows in two places twice), and whether anything of the editor's stands in on the
 *  page (a stand-in or its bar, a move's copy, or an element taken off for a delete, whose place a `so-deleted` comment
 *  keeps): `busy|id,id,…`. */
const READ_SECTIONS = `() => {
  const ids = [];
  for (const el of document.querySelectorAll('[data-so-node]')) {
    if (el.closest('[data-so-move-hidden]')) continue;
    const id = el.getAttribute('data-so-node');
    // Inside an element of its own address it is that one, wrapped; anywhere else the page shows it again.
    if (el.parentElement && el.parentElement.closest('[data-so-node="' + CSS.escape(id) + '"]')) continue;
    ids.push(id);
  }
  let busy = document.querySelector('[data-so-stand-in], [data-so-stand-in-bar], [data-so-move-copy], [data-so-move-hidden]') ? 1 : 0;
  const walk = document.createNodeIterator(document.body, NodeFilter.SHOW_COMMENT);
  for (let c = walk.nextNode(); c && !busy; c = walk.nextNode()) if (c.data === 'so-deleted') busy = 1;
  return busy + '|' + ids.join(',');
}`;
/** An element's computed property, and whether a style or a site style shown before its save is on the page. */
const READ_PAINT = (sel: string, prop: 'color' | 'backgroundColor', overlay: string) => `() => {
  const el = document.querySelector(${JSON.stringify(sel)});
  if (!el) return null;
  return (document.querySelector(${JSON.stringify(overlay)}) ? 1 : 0) + '|' + getComputedStyle(el).${prop};
}`;
const STYLE_OVERLAY = 'style[data-so-style-preview], [data-so-sp]';
const TOKEN_OVERLAY = 'style[data-so-token-preview]';

/** The latency marks of one scenario's samples of one kind. */
const latencySamples = (t: Trace, scenario: string, kind: string) =>
  t.all('latency.sample', (r) => r.proc === 'renderer' && r.attrs?.scenario === scenario && r.attrs?.kind === kind);

/** How one sample is done: what to read on the page, what to wait for, and how to read what the page showed. */
interface LatencySpec {
  scenario: string;
  kind: string;
  i: number;
  /** The reading (a function's source) the frame takes each frame. */
  read: string;
  /** The editor event the edit starts at. */
  arm: { type: 'keydown' | 'pointerdown' | 'pointerup' | 'click' | 'change'; key?: string };
  /** Make the edit, as a person does. */
  act(): Promise<void>;
  /** Once acted: the revision that holds the edit, once the project has it. */
  revision(): Promise<number>;
  /** Once the page shows that revision, with `left()` the time the edit has left: how to read the frame's readings (the
   *  part before `|` is the overlay flag). */
  classify(left: () => number): Promise<(value: string) => FrameState>;
  /** A scrub's colours on the way count as the first change. */
  anyChange?: boolean;
}

/** Until `cond` holds, every 50 ms, for `ms` at most; whether it did. */
async function until(cond: () => Promise<boolean>, ms: number): Promise<boolean> {
  for (const end = performance.now() + ms; ; await sleep(50)) {
    if (await cond()) return true;
    if (performance.now() >= end) return false;
  }
}

/**
 * Time one edit: the preview's clock set against the editor's, every frame the page draws watched from before the input
 * until the saved result has shown, untouched, for LATENCY_HOLD_MS; then a `latency.sample` mark with the input, the
 * first frame that showed the edit, the first frame of the saved result's last clean run, and the stale frames, all on
 * the editor's clock. An edit the page has not shown saved within LATENCY_SETTLE_MS, or a page loaded again meanwhile
 * (the watch is gone with it), fails the iteration.
 */
async function latencySample(ctx: ScenarioContext, spec: LatencySpec): Promise<void> {
  const { win } = ctx;
  const frame = preview(win);
  const what = `${spec.kind} ${spec.i + 1}`;
  await frame.locator('html').evaluate(ANSWER_CLOCK);
  const clock = (await win.evaluate(PING_CLOCK)) as { rtt: number; offset: number; doc: string; pages: number } | null;
  expect(clock, `the preview frame did not answer the clock's pings before ${what}`);
  expect(clock.pages === 1, `the preview loaded its page again while its clock was read before ${what}`);
  const clockErr = clock.rtt / 2 + 0.5;
  expect(
    clockErr <= LATENCY_CLOCK_MS,
    `the preview frame's clock is known to ${clockErr.toFixed(1)} ms before ${what}, not ${LATENCY_CLOCK_MS}`
  );
  await frame.locator('html').evaluate(WATCH_LATENCY_FRAMES(spec.read));
  const from = (await ctx.waitTrace(() => true, 0)).records.at(-1)?.t ?? 0;
  await win.evaluate((arm) => {
    const g = globalThis as unknown as { __soLatencyArm?: unknown; __soLatencyInput?: number | null };
    g.__soLatencyInput = null;
    g.__soLatencyArm = arm;
  }, spec.arm);
  let stopped = false;
  const stop = async () => {
    if (stopped) return null;
    stopped = true;
    return (await frame
      .locator('html')
      .evaluate(() => (globalThis as unknown as { __soLatencyWatch?: { stop(): unknown } }).__soLatencyWatch?.stop() ?? null)
      .catch(() => null)) as { keys: string[]; frames: Array<[number, number]>; doc: string | null } | null;
  };
  // One deadline for the edit, from its input to the page showing it saved, on this process's monotonic clock.
  let deadline = performance.now() + LATENCY_SETTLE_MS;
  const left = () => Math.max(0, deadline - performance.now());
  const late = `${what} was not shown saved within ${LATENCY_SETTLE_MS / 1000}s of its input`;
  try {
    await spec.act();
    const input = (await win.evaluate(() => (globalThis as unknown as { __soLatencyInput?: number | null }).__soLatencyInput ?? null)) as
      number | null;
    expect(typeof input === 'number', `the editor saw no ${spec.arm.type} for ${what}`);
    const since = (await win.evaluate(() => performance.timeOrigin + performance.now())) - input;
    deadline = performance.now() + LATENCY_SETTLE_MS - since;
    const revision = await spec.revision();
    // The editor's marks of the edit's revision, on the editor's clock, from its input on.
    const t = await ctx.waitTrace(
      (t) => !!t.first('canvas.revisionApplied', atRevision(revision), input) && !!t.first('renderer.commit', atRevision(revision), input),
      left()
    );
    const applied = t.first('canvas.revisionApplied', atRevision(revision), input);
    const commit = t.first('renderer.commit', atRevision(revision), input);
    expect(applied && commit, `${late} (revision ${revision} never reached the page)`);
    expect(!t.first('canvas.ready', inProc('renderer'), from), `the preview loaded its page again during ${what}`);
    const classify = await spec.classify(left);
    // Until the saved result, clean, has been every frame for LATENCY_HOLD_MS: a step back starts the hold again.
    const watch = frame.locator('html');
    type Seen = { keys: string[]; frames: Array<[number, number]>; doc: string | null };
    let seen = null as Seen | null;
    let gone = false;
    const take = async () => {
      const keys = (await watch
        .evaluate(() => (globalThis as unknown as { __soLatencyWatch?: { keys(): string[] } }).__soLatencyWatch?.keys() ?? null)
        .catch(() => null)) as string[] | null;
      if (!keys) return (gone = true);
      const good = keys.flatMap((k, i) => (k && k.slice(1).startsWith('0|') && classify(k.slice(1)) === 'new' ? [i] : []));
      seen = (await watch
        .evaluate(
          (_html, a) =>
            (
              globalThis as unknown as { __soLatencyWatch?: { take(g: number[], since: number, ms: number): unknown } }
            ).__soLatencyWatch?.take(a.good, a.since, a.ms) ?? null,
          { good, since: input - clock.offset, ms: LATENCY_HOLD_MS }
        )
        .catch(() => null)) as Seen | null;
      return seen !== null;
    };
    expect(await until(take, left() + LATENCY_HOLD_MS), `${late} (and held for ${LATENCY_HOLD_MS} ms)`);
    expect(!gone, `the preview loaded its page again during ${what} (its frame watch is gone)`);
    expect(seen, `${late} (and held for ${LATENCY_HOLD_MS} ms)`);
    stopped = true;
    expect(seen.doc === clock.doc, `the preview loaded its page again during ${what} (the watch is on another page than the clock)`);
    const { keys } = seen;
    const frames: LatencyFrame[] = seen.frames.map(([tf, k]) => {
      const key = keys[k];
      if (!key) return { t: tf + clock.offset, state: 'missing', clean: false };
      const value = key.slice(1);
      return { t: tf + clock.offset, state: classify(value), clean: value.startsWith('0|') };
    });
    expect(
      frames.length && frames[0].state === 'old',
      `the page did not show ${what}'s element as it was before the edit (its first frame read ${frames[0]?.state ?? 'nothing'})`
    );
    // The page changed by itself before the input (an earlier edit landing late): this edit's frames are not its own.
    // A frame within the clock's error of the input may be just after it.
    const early = frames.find((f) => f.t < input - clockErr && f.state !== 'old');
    expect(!early, `the page showed ${early?.state} before ${what}'s input`);
    const got = frameLatency(frames, input, commit.t, spec.anyChange);
    expect(got.firstVisual !== null && got.clean !== null, `the page never showed ${what}`);
    expect(
      frames[frames.length - 1].t - got.clean >= LATENCY_HOLD_MS,
      `the page did not keep showing ${what} as saved for ${LATENCY_HOLD_MS} ms`
    );
    expect(Math.max(got.clean, applied.t) - input <= LATENCY_SETTLE_MS, late);
    await markAt(
      win,
      'latency.sample',
      {
        scenario: spec.scenario,
        kind: spec.kind,
        i: spec.i,
        revision,
        input,
        firstVisual: got.firstVisual,
        clean: got.clean,
        stale: got.stale,
        frames: frames.length,
        clockErr: Math.round(clockErr * 100) / 100
      },
      Math.max(got.clean, applied.t)
    );
  } finally {
    await stop();
    await win.evaluate(() => void ((globalThis as unknown as { __soLatencyArm?: unknown }).__soLatencyArm = null)).catch(() => undefined);
  }
}

/**
 * The p50 and p95 of each kind's first visual change and reconciled completion (`<scenario>.<kind>.firstVisual.p50` …
 * `.reconciledHmr.p95`), each from its input; the stale frames, added up; and how many samples there were. The reconciled
 * completion is the later of the preview saying it shows the edit's revision and the page first drawing the saved result
 * clean (the last such run, which held). A kind without exactly one sample of each of LATENCY_SAMPLES, a sample missing a
 * time, or one whose revision the preview never said it showed after its input, is missing.
 */
export function measureLatency(trace: Trace, scenario: string, kinds: readonly string[]): Collector {
  const m = new Collector();
  const start = m.need('scenario.start (renderer)', trace.first('scenario.start', forScenario(scenario, 'renderer')));
  const end = m.need('scenario.end (renderer)', trace.first('scenario.end', forScenario(scenario, 'renderer')));
  if (!start) return m;
  const num = (r: PerfRecord, k: string) => (typeof r.attrs?.[k] === 'number' ? (r.attrs[k] as number) : NaN);
  for (const kind of kinds) {
    const samples = latencySamples(trace, scenario, kind).filter((r) => r.t >= start.t && (!end || r.t <= end.t));
    // Exactly one of each: a sample left out, or one done twice, is not the same measurement.
    const indexes = new Set(samples.map((s) => num(s, 'i')));
    if (
      samples.length !== LATENCY_SAMPLES ||
      indexes.size !== LATENCY_SAMPLES ||
      [...indexes].some((i) => !(Number.isInteger(i) && i >= 0 && i < LATENCY_SAMPLES))
    ) {
      m.need(`latency.sample ${kind} (${samples.length} of ${LATENCY_SAMPLES}, each once)`, undefined);
      continue;
    }
    const bad = samples.find((s) => ['input', 'revision', 'firstVisual', 'clean', 'stale'].some((k) => !Number.isFinite(num(s, k))));
    if (bad) {
      m.need(`latency.sample ${kind} ${num(bad, 'i') + 1} (with its times and stale frames)`, undefined);
      continue;
    }
    const first: number[] = [];
    const reconciled: number[] = [];
    let stale = 0;
    for (const s of samples) {
      const input = num(s, 'input');
      const applied = m.need(
        `canvas.revisionApplied (${kind} ${num(s, 'i') + 1})`,
        trace.first('canvas.revisionApplied', atRevision(num(s, 'revision')), input)
      );
      if (!applied) continue;
      first.push(num(s, 'firstVisual') - input);
      reconciled.push(Math.max(applied.t, num(s, 'clean')) - input);
      stale += num(s, 'stale');
    }
    if (first.length !== samples.length) continue;
    const name = (metric: string) => `${scenario}.${kind}.${metric}`;
    m.ms(name('firstVisual.p50'), percentile(first, 50));
    m.ms(name('firstVisual.p95'), percentile(first, 95));
    m.ms(name('reconciledHmr.p50'), percentile(reconciled, 50));
    m.ms(name('reconciledHmr.p95'), percentile(reconciled, 95));
    m.count(name('staleFrames'), stale);
    m.count(name('samples'), samples.length);
  }
  return m;
}

/** The hero's Heading part: the Inspector's Style section shown and the part chosen (untimed). */
async function heroHeadingPart(ctx: ScenarioContext) {
  const { win, fixture } = ctx;
  const inspector = win.locator('#dock-panel-inspect');
  const styleHead = inspector.locator('button.section-head', { hasText: /^Style/ }).first();
  if ((await styleHead.getAttribute('aria-expanded')) === 'false') await styleHead.click();
  const partSelect = inspector.locator(`[id="${fixture.heroId}-style-part"]`);
  await partSelect.waitFor({ timeout: 15_000 });
  await partSelect.selectOption('heading');
  const control = inspector.locator('[data-prop="color"] select').first();
  await control.waitFor({ timeout: 15_000 });
  return control;
}

/** The home hero selected in Layers and the Inspector shown (untimed). */
async function selectHeroInLayers(ctx: ScenarioContext) {
  const { win } = ctx;
  const hero = win.getByRole('treeitem', { name: HERO_NAME }).first();
  if (!(await hero.isVisible())) await win.getByRole('button', { name: 'Layers', exact: true }).first().click();
  await hero.click();
  await showRailView(win, 'inspect');
}

/** Once every save has landed and the revision has stopped moving: that revision. */
async function settledRevision(win: Page, holds: (s: NonNullable<Snapshot>) => boolean, what: string): Promise<number> {
  const deadline = Date.now() + LATENCY_SETTLE_MS;
  let at = -1;
  for (;;) {
    const s = await snapshotOf(win);
    expect(s, `the project closed during ${what}`);
    const saving =
      (await win
        .locator('.toolbar .save-state')
        .innerText()
        .catch(() => '')) !== 'Saved';
    if (!saving && s.revision === at && holds(s)) return at;
    at = s.revision;
    expect(Date.now() < deadline, `${what} was not saved within ${LATENCY_SETTLE_MS / 1000}s (the project is at revision ${s.revision})`);
    await sleep(100);
  }
}

/** The revision after `was` once the project has it (and nothing more), within LATENCY_SETTLE_MS. */
async function nextRevision(win: Page, was: number, what: string): Promise<number> {
  let s: Snapshot = null;
  expect(
    await until(async () => ((s = await snapshotOf(win))?.revision ?? was) > was, LATENCY_SETTLE_MS),
    `${what} was not saved within ${LATENCY_SETTLE_MS / 1000}s`
  );
  const now = (s as Snapshot)!.revision;
  expect(now === was + 1, `${what} took the project from revision ${was} to ${now}, not one step`);
  return now;
}

export const styleLatency: Scenario = {
  name: 'styleLatency',
  after: 'open',
  deadlineMs: 15 * 60_000,
  description:
    'Edit the home hero’s Heading text in the Inspector and check the preview’s stylesheets are not written; then set its Heading part’s Color to a site color, and scrub the Brand color’s hue in Site styles, 20 times each; time each from its input to the first frame the preview drew with it, and to the page showing it saved with nothing laid over it, and count the stale frames drawn after the editor committed it.',
  async run(ctx) {
    const { win, fixture, projectDir } = ctx;
    const frame = preview(win);
    const scenario = 'styleLatency';
    const sel = `[data-so-node="${fixture.heroId}"][data-so-code] .hero__heading`;
    await selectHeroInLayers(ctx);
    const field = win.locator('#dock-panel-inspect').getByRole('textbox', { name: 'Heading', exact: true }).first();
    await field.waitFor({ timeout: 15_000 });
    await frame.locator(sel).first().waitFor({ timeout: 30_000 });
    await win.evaluate(WATCH_LATENCY_INPUT);
    await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
    await settledAgain(ctx);
    await ctx.mark('scenario.start', { scenario });

    // Text only: no stylesheet of the preview's is written for it.
    let rewrites = 0;
    for (let k = 1; k <= TEXT_EDITS; k++) {
      const heading = `${LATENCY_HEADING} ${ctx.iteration}.${k}`;
      const was = await snapshotOf(win);
      expect(was, 'no project is open');
      const before = devStylesheets(projectDir);
      expect(before.size > 0, 'the preview has no stylesheets of the site’s styles to watch');
      const from = (await ctx.waitTrace(() => true, 0)).records.at(-1)?.t ?? 0;
      await field.fill(heading);
      await win.keyboard.press('Tab');
      const revision = await nextRevision(win, was.revision, `the text edit ${k}`);
      const t = await ctx.waitTrace((t) => !!t.first('canvas.revisionApplied', atRevision(revision), from), LATENCY_SETTLE_MS);
      expect(t.first('canvas.revisionApplied', atRevision(revision), from), `the text edit ${k} did not reach the page`);
      await frame.locator(sel).filter({ hasText: heading }).first().waitFor({ timeout: LATENCY_SETTLE_MS });
      await sleep(Math.max(ctx.settleMs, 500));
      rewrites += stylesheetRewrites(before, devStylesheets(projectDir));
    }
    await ctx.mark('latency.stylesheets', { scenario, kind: 'text', edits: TEXT_EDITS, rewrites });
    expect(rewrites === 0, `${TEXT_EDITS} text-only edits wrote the preview’s stylesheets ${rewrites} times, not none`);

    // Style: the Heading part's Color, to each of two site colours in turn. Untimed first, the heading is given one, so
    // every timed pick changes an override the heading already has (the first one also adds its class to the page);
    // and untimed last, it is left on the one that is not Brand, so the scrubs after change the button alone.
    const control = await heroHeadingPart(ctx);
    await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
    const paint = (s: string) =>
      frame
        .locator(s)
        .first()
        .evaluate((el) => (globalThis as unknown as { getComputedStyle(e: unknown): { color: string } }).getComputedStyle(el).color);
    /** The colour a site colour paints on the page, as the page's own stylesheet defines it. */
    const tokenPaint = (token: string) =>
      frame.locator('body').evaluate((body, v) => {
        type El = { style: { color: string }; remove(): void };
        const doc = (globalThis as unknown as { document: { createElement(t: string): El } }).document;
        const probe = doc.createElement('span');
        probe.style.color = `var(${v})`;
        (body as unknown as { append(e: El): void }).append(probe);
        const c = (globalThis as unknown as { getComputedStyle(e: unknown): { color: string } }).getComputedStyle(probe).color;
        probe.remove();
        return c;
      }, tokenVar(token));
    const pickUntimed = async (option: string) => {
      const was = await snapshotOf(win);
      expect(was, 'no project is open');
      await control.selectOption(option);
      const r = await nextRevision(win, was.revision, `setting the heading’s color to ${option}`);
      const t = await ctx.waitTrace((t) => !!t.first('canvas.revisionApplied', atRevision(r)), LATENCY_SETTLE_MS);
      expect(t.first('canvas.revisionApplied', atRevision(r)), `setting the heading’s color to ${option} did not reach the page`);
      await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
    };
    await pickUntimed(LATENCY_STYLE_TOKENS[1]);
    for (let i = 0; i < LATENCY_SAMPLES; i++) {
      const was = await snapshotOf(win);
      expect(was, 'no project is open');
      const held = partStyle(was.state.pages[fixture.homePageId], fixture.heroId, 'heading', 'color');
      const option = LATENCY_STYLE_TOKENS.find((o) => o.slice('token:'.length) !== held) ?? LATENCY_STYLE_TOKENS[0];
      const token = option.slice('token:'.length);
      const oldColor = await paint(sel);
      await latencySample(ctx, {
        scenario,
        kind: 'style',
        i,
        read: READ_PAINT(sel, 'color', STYLE_OVERLAY),
        arm: { type: 'change' },
        act: () => control.selectOption(option).then(() => undefined),
        revision: async () => {
          const r = await nextRevision(win, was.revision, `setting the heading’s color ${i + 1}`);
          const s = await snapshotOf(win);
          expect(
            s && partStyle(s.state.pages[fixture.homePageId], fixture.heroId, 'heading', 'color') === token,
            `the project does not hold ${token} as the hero’s heading color`
          );
          return r;
        },
        classify: async (left) => {
          const newColor = await tokenPaint(token);
          expect(newColor !== oldColor, `${token} paints ${newColor}, which the hero’s heading already shows`);
          const shown = async () => (await frame.locator(STYLE_OVERLAY).count()) === 0 && (await paint(sel)) === newColor;
          expect(await until(shown, left()), `the hero’s heading did not show ${token} (${newColor}) saved, with nothing laid over it`);
          return (v) => {
            const c = v.slice(2);
            return c === newColor ? 'new' : c === oldColor ? 'old' : 'other';
          };
        }
      });
    }

    await pickUntimed(LATENCY_STYLE_TOKENS[0]);

    // Site styles: the Brand colour's hue scrubbed in its picker, four steps a scrub.
    if ((await win.locator('.rail-right [data-rail="styles"]').getAttribute('aria-pressed')) !== 'true')
      await win.locator('.rail-right [data-rail="styles"]').click();
    // Open Basics in Site styles. Its first row is Brand.
    await win.locator('#site-styles-row-tok-basics').click();
    const row = win.locator('#site-styles-panel-tok-basics [data-ss-row]').first();
    const pop = win.locator('.color-pop');
    const cta = '.so-btn--primary';
    await frame.locator(cta).first().waitFor({ timeout: 30_000 });
    const ctaPaint = () =>
      frame
        .locator(cta)
        .first()
        .evaluate(
          (el) =>
            (globalThis as unknown as { getComputedStyle(e: unknown): { backgroundColor: string } }).getComputedStyle(el).backgroundColor
        );
    let tokenRewrites = 0;
    for (let i = 0; i < LATENCY_SAMPLES; i++) {
      if (!(await pop.isVisible().catch(() => false))) {
        await row.locator('button.color-pick').click();
        await pop.waitFor({ timeout: 15_000 });
        await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
      }
      const hue = pop.getByRole('slider', { name: 'Hue' });
      const box = await hue.boundingBox();
      expect(box, 'the Brand color’s picker shows no hue slider');
      const was = await snapshotOf(win);
      expect(was, 'no project is open');
      const wasValue = String(was.state.tokens.overrides[BRAND] ?? '');
      const oldColor = await ctaPaint();
      const before = i === 0 ? devStylesheets(projectDir) : null;
      // Four steps across 15% of the slider, one way and then back the other at the far side, so every scrub jumps as
      // far from where the last ended and ends on a hue of its own.
      const at = (k: number) => ({ x: box.x + box.width * (i % 2 ? 0.8 - k * 0.05 : 0.2 + k * 0.05), y: box.y + box.height / 2 });
      let finalHex = '';
      await latencySample(ctx, {
        scenario,
        kind: 'token',
        i,
        anyChange: true,
        read: READ_PAINT(cta, 'backgroundColor', TOKEN_OVERLAY),
        arm: { type: 'pointerdown' },
        act: async () => {
          await win.mouse.move(at(0).x, at(0).y);
          await input(win.mouse.down(), 'the press on the hue');
          try {
            for (let k = 1; k < 4; k++) {
              await sleep(50);
              await input(win.mouse.move(at(k).x, at(k).y), 'a step of the hue');
            }
            await sleep(50);
          } finally {
            await win.mouse.up();
          }
          finalHex = (await pop.locator('input.color-pop-hex').inputValue()).trim().toLowerCase();
          expect(/^#[0-9a-f]{6}$/.test(finalHex), `the picker shows ${finalHex}, not a color`);
          expect(finalHex !== wasValue.toLowerCase(), `the scrub ended on the color it started from (${finalHex})`);
        },
        revision: () =>
          settledRevision(win, (s) => String(s.state.tokens.overrides[BRAND] ?? '').toLowerCase() === finalHex, `the Brand scrub ${i + 1}`),
        classify: async (left) => {
          const want = rgbOf(finalHex);
          expect(
            await until(async () => (await frame.locator(TOKEN_OVERLAY).count()) === 0 && (await ctaPaint()) === want, left()),
            `the page did not show the Brand color saved as ${finalHex}`
          );
          return (v) => {
            const c = v.slice(2);
            return c === want ? 'new' : c === oldColor ? 'old' : 'other';
          };
        }
      });
      if (before) {
        tokenRewrites = stylesheetRewrites(before, devStylesheets(projectDir));
        await ctx.mark('latency.stylesheets', { scenario, kind: 'token', edits: 1, rewrites: tokenRewrites });
        // The probe watches the files a site style is written to: a Brand change rewrites tokens.css.
        expect(tokenRewrites > 0, 'a Brand color change wrote none of the preview’s stylesheets: the probe watches the wrong files');
      }
    }
    await win.keyboard.press('Escape');
    const onDisk = JSON.parse(readFileSync(join(projectDir, 'siteorigin', 'tokens.json'), 'utf8')) as {
      overrides?: Record<string, unknown>;
    };
    const last = await snapshotOf(win);
    expect(
      last && onDisk.overrides?.[BRAND] === last.state.tokens.overrides[BRAND],
      `tokens.json on disk holds ${String(onDisk.overrides?.[BRAND])}, not the Brand color last saved`
    );
    await sleep(ctx.settleMs);
    await ctx.mark('scenario.end', { scenario });
    await ctx.waitTrace(
      (t) => !!t.first('scenario.end', forScenario(scenario, 'renderer')) && !!t.first('scenario.end', forScenario(scenario, 'main'))
    );
  },
  measure: (trace) => measureStyleLatency(trace)
};

/** `styleLatency`'s metrics: its samples' (measureLatency), and the stylesheets the text-only edits wrote, which must be none. */
export function measureStyleLatency(trace: Trace): Collector {
  const m = measureLatency(trace, 'styleLatency', STYLE_LATENCY_KINDS);
  const text = m.need(
    'latency.stylesheets (text)',
    trace.first('latency.stylesheets', (r) => r.proc === 'renderer' && r.attrs?.scenario === 'styleLatency' && r.attrs?.kind === 'text')
  );
  const n = text?.attrs?.rewrites;
  if (text && typeof n !== 'number') m.need('latency.stylesheets (text, with its rewrites)', undefined);
  else if (text) {
    // Reported as counted: the run's own check fails the iteration when it is not 0.
    m.count('styleLatency.text.devStylesheetWrites', n as number);
  }
  return m;
}

/** The page's sections (its roots), from the project the editor holds. */
async function pageRoots(win: Page, pageId: string): Promise<{ revision: number; roots: string[] }> {
  const s = await snapshotOf(win);
  expect(s, 'no project is open');
  return { revision: s.revision, roots: [...s.state.pages[pageId].rootIds] };
}

/** A frame's sections, as the page's roots (of `known`) in the order it shows them. */
const shownRoots = (value: string, known: Set<string>) =>
  value
    .slice(2)
    .split(',')
    .filter((id) => known.has(id));

/** How a frame of the sections reads for an edit that takes the page's roots from `before` to `after`. */
const rootsState =
  (before: string[], after: string[]) =>
  (value: string): FrameState => {
    const shown = shownRoots(value, new Set([...before, ...after])).join();
    return shown === after.join() ? 'new' : shown === before.join() ? 'old' : 'other';
  };

/** A point of an element of the page, in the window: the frame's box plus the element's place in the page, scaled. */
async function pointInPage(win: Page, el: Locator, fx: number, fy: number) {
  const frame = await win.locator('.frame-box iframe').boundingBox();
  expect(frame, 'the canvas shows no preview frame');
  const {
    boxes: [r],
    viewWidth
  } = await el.evaluate(canvasTarget, { element: true as const });
  expect(r && r.width > 0 && r.height > 0, 'an element of the page shows nothing to point at');
  const scale = frame.width / viewWidth;
  return { x: frame.x + (r.x + r.width * fx) * scale, y: frame.y + (r.y + r.height * fy) * scale, frame, scale };
}

export const insertLatency: Scenario = {
  name: 'insertLatency',
  after: 'open',
  deadlineMs: 20 * 60_000,
  description:
    'With the home hero selected, insert a Paragraph from the command menu (a section of its own after the hero), duplicate that section, drag the copy past the Logo strip on the canvas and delete it, 20 times; time each from its input to the first frame the preview drew with it, and to the page showing it saved with nothing standing in, and count the stale frames drawn after the editor committed it.',
  async run(ctx) {
    const { win, fixture } = ctx;
    const frame = preview(win);
    const scenario = 'insertLatency';
    const pageId = fixture.homePageId;
    const layersRow = (id: string) => win.locator(`.layers-tree [data-node="${id}"]`).first();
    const selectRow = async (id: string) => {
      await layersRow(id).scrollIntoViewIfNeeded();
      await layersRow(id).click();
      await win.locator(`.layers-tree [data-node="${id}"][aria-selected="true"]`).first().waitFor({ timeout: 15_000 });
      await win.locator('.ov-chip').first().waitFor({ timeout: 15_000 });
    };
    await selectHeroInLayers(ctx);
    await win.evaluate(WATCH_LATENCY_INPUT);
    await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
    await settledAgain(ctx);
    const baseline = await pageRoots(win, pageId);
    const heroAt = baseline.roots.indexOf(fixture.heroId);
    expect(heroAt >= 0 && heroAt + 1 < baseline.roots.length, 'the home hero is not followed by another section on the home page');
    await ctx.mark('scenario.start', { scenario });
    /** One structural edit, timed: from `before`'s roots to what `expectRoots` says they become. */
    const structural = async (
      kind: (typeof INSERT_LATENCY_KINDS)[number],
      i: number,
      arm: LatencySpec['arm'],
      act: () => Promise<void>,
      expectRoots: (before: string[], after: string[]) => void
    ): Promise<string[]> => {
      const before = await pageRoots(win, pageId);
      let after: string[] = [];
      await latencySample(ctx, {
        scenario,
        kind,
        i,
        read: READ_SECTIONS,
        arm,
        act,
        revision: async () => {
          const r = await nextRevision(win, before.revision, `the ${kind} ${i + 1}`);
          after = (await pageRoots(win, pageId)).roots;
          expectRoots(before.roots, after);
          return r;
        },
        classify: async () => rootsState(before.roots, after)
      });
      return after;
    };
    for (let i = 0; i < LATENCY_SAMPLES; i++) {
      // Insert: a Paragraph after the hero, which holds no content of its own, comes in a section of its own.
      await selectRow(fixture.heroId);
      await win.keyboard.press('ControlOrMeta+K');
      const search = win.getByRole('combobox', { name: 'Search pages, sections, content and commands' });
      await search.waitFor({ timeout: 15_000 });
      await search.fill('paragraph');
      const option = win.getByRole('option', { name: /^Insert Paragraph Element/ }).first();
      await option.waitFor({ timeout: 15_000 });
      let section = '';
      const inserted = await structural(
        'insert',
        i,
        { type: 'click' },
        () => option.click(),
        (b, a) => {
          section = a[b.indexOf(fixture.heroId) + 1];
          expect(
            a.length === b.length + 1 && !b.includes(section) && a.filter((id) => id !== section).join() === b.join(),
            'the Paragraph did not come in a section of its own right after the hero'
          );
        }
      );
      // Duplicate: the new section, copied right after itself.
      await selectRow(section);
      let copy = '';
      await structural(
        'duplicate',
        i,
        { type: 'keydown', key: 'd' },
        () => win.keyboard.press('ControlOrMeta+D'),
        (b, a) => {
          copy = a[b.indexOf(section) + 1];
          expect(
            a.length === b.length + 1 && !b.includes(copy) && a.filter((id) => id !== copy).join() === b.join(),
            'the duplicate did not land right after the section it copies'
          );
        }
      );
      // Reorder: the copy dragged by its grip down past the section after it (the Logo strip), and let go there.
      await selectRow(copy);
      const next = inserted[inserted.indexOf(section) + 1];
      const shot = await snapshotOf(win);
      expect(shot, 'no project is open');
      const nextName = displayName(shot.state, shot.state.pages[pageId].nodes[next]);
      const target = frame.locator(`[data-so-node="${next}"]`).first();
      // The canvas scrolled so the section dragged past sits in the middle of what it shows.
      const view = await win.locator('.canvas-scroll').boundingBox();
      expect(view, 'the canvas has no box');
      // The fitted page scrolls inside the frame. Moving the surrounding editor alone can leave
      // the entire target below the frame, where no release can put a section after it.
      const mid = await pointInPage(win, target, 0.5, 0.5);
      const top = Math.max(view.y, mid.frame.y);
      const bottom = Math.min(view.y + view.height, mid.frame.y + mid.frame.height);
      expect(top < bottom, 'the canvas shows none of the preview frame');
      await frame.locator('html').evaluate(
        (_html, dy) => {
          (globalThis as unknown as { scrollBy(o: object): void }).scrollBy({ top: dy, behavior: 'instant' });
        },
        (mid.y - (top + bottom) / 2) / mid.scale
      );
      await settledScroll(frame);
      await sleep(300);
      const aim = await pointInPage(win, target, 0.5, 0.75);
      expect(aim.y > top && aim.y < bottom, `the drop target is at ${aim.y}, outside the visible canvas (${top} to ${bottom})`);
      const grip = await selectionGrip(win);
      expect(grip, 'the selection shows no grip to drag it by');
      await structural(
        'reorder',
        i,
        { type: 'pointerup' },
        async () => {
          const from = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
          await win.mouse.move(from.x, from.y);
          await input(win.mouse.down(), 'the press on the grip');
          let pressed = true;
          try {
            const to = await pointInPage(win, target, 0.5, 0.75);
            for (let k = 1; k <= 12; k++) {
              await input(win.mouse.move(from.x + ((to.x - from.x) * k) / 12, from.y + ((to.y - from.y) * k) / 12), 'a pointer move');
              await sleep(STEP_MS);
            }
            // Down the section's lower edge, as a hand finds the place, until the drop line says it goes after it.
            const label = win.locator('[data-testid="insert-drop-label"] .what').first();
            let said = '';
            for (const fy of [0.75, 0.85, 0.92, 0.97, 1.01, 1.04]) {
              const p = await pointInPage(win, target, 0.5, fy);
              await input(win.mouse.move(p.x, p.y), 'a pointer move');
              // Long enough for the lists measured where the pointer is to land: the release then drops by them.
              await sleep(400);
              said = ((await label.textContent({ timeout: 2_000 }).catch(() => null)) ?? '').trim();
              if (!said.endsWith(` after ${nextName}`)) continue;
              // The canvas keeps its last label while it measures again: the label must still say so a beat later.
              await sleep(200);
              said = ((await label.textContent({ timeout: 2_000 }).catch(() => null)) ?? '').trim();
              if (said.endsWith(` after ${nextName}`)) break;
            }
            expect(said.endsWith(` after ${nextName}`), `the drop line said “${said}”, never that the copy goes after ${nextName}`);
            pressed = false;
            await input(win.mouse.up(), 'the release');
          } finally {
            if (pressed) {
              await win.keyboard.press('Escape').catch(() => undefined);
              await win.mouse.up().catch(() => undefined);
            }
          }
        },
        (b, a) => {
          const want = b.filter((id) => id !== copy);
          want.splice(want.indexOf(next) + 1, 0, copy);
          expect(a.join() === want.join(), 'the drop did not put the copy right after the section it was dragged past');
        }
      );
      // Delete: the copy, from its row in Layers, where the key is the editor's.
      await selectRow(copy);
      await layersRow(copy).focus();
      await structural(
        'delete',
        i,
        { type: 'keydown', key: 'Backspace' },
        () => win.keyboard.press('Backspace'),
        (b, a) => expect(a.join() === b.filter((id) => id !== copy).join(), 'the delete did not take the copy, and only it, off the page')
      );
      // Untimed: the inserted section deleted too, so the next round starts from the page as it was.
      const was = await pageRoots(win, pageId);
      await selectRow(section);
      await layersRow(section).focus();
      await win.keyboard.press('Backspace');
      const r = await nextRevision(win, was.revision, 'deleting the inserted section');
      const t = await ctx.waitTrace((t) => !!t.first('canvas.revisionApplied', atRevision(r)), LATENCY_SETTLE_MS);
      expect(t.first('canvas.revisionApplied', atRevision(r)), `deleting the section inserted in round ${i + 1} did not reach the page`);
      const now = await pageRoots(win, pageId);
      expect(now.roots.join() === baseline.roots.join(), `round ${i + 1} left the home page’s sections other than they were`);
      await win.keyboard.press('Escape').catch(() => undefined);
    }
    await sleep(ctx.settleMs);
    await ctx.mark('scenario.end', { scenario });
    await ctx.waitTrace(
      (t) => !!t.first('scenario.end', forScenario(scenario, 'renderer')) && !!t.first('scenario.end', forScenario(scenario, 'main'))
    );
  },
  measure: (trace) => measureLatency(trace, 'insertLatency', INSERT_LATENCY_KINDS)
};

// ---------------------------------------------------------------------------
// editFullHistory
// ---------------------------------------------------------------------------

/** The headings the edits that fill History set, numbered, so each is a step of its own and the last is known. */
const FILLER_HEADING = 'Filler heading';
/** What the timed edit types, never what `edit` typed before it in the same launch. */
const FULL_HISTORY_HEADING = 'Full History heading';

export const editFullHistory: Scenario = {
  name: 'editFullHistory',
  after: 'open',
  description: `Fill History to its limit of ${HISTORY_LIMIT} steps (untimed), then change the home hero’s Heading in the Inspector, so the edit lets the oldest step go, and wait for the preview to show it.`,
  async run(ctx) {
    const { win, fixture } = ctx;
    // Not what is measured: each filler is an edit of its own through the editor's API, as an AI batch or a script
    // makes them, without the Inspector's joining of quick edits to one field.
    const failed = await win.evaluate(
      async ([pageId, nodeId, steps, text]) => {
        const project = (globalThis as unknown as EditorPage).builder.project;
        for (let i = 1; i <= steps; i++) {
          const r = await project.apply(
            {
              operations: [
                { type: 'instance.setProp', owner: { kind: 'page', id: pageId }, nodeId, prop: 'heading', value: `${text} ${i}` }
              ]
            },
            { label: 'Benchmark filler' }
          );
          if (!r.ok) return `filler edit ${i} was refused: ${r.error?.message ?? 'no reason given'}`;
        }
        return null;
      },
      [fixture.homePageId, fixture.heroId, HISTORY_LIMIT, FILLER_HEADING] as const
    );
    expect(failed === null, failed ?? '');
    const filled = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
    const steps = filled?.history.entries ?? [];
    expect(
      steps.length === HISTORY_LIMIT && steps.every((e) => e.applied),
      `History holds ${steps.length} steps before the edit, not ${HISTORY_LIMIT} applied ones`
    );
    await preview(win)
      .getByRole('heading', { name: `${FILLER_HEADING} ${HISTORY_LIMIT}`, exact: true, level: 1 })
      .first()
      .waitFor({ timeout: 60_000 });
    const oldest = steps[0].id;
    await editHeroHeading(ctx, 'editFullHistory', FULL_HISTORY_HEADING, (after, target) => {
      const entries = after.history.entries;
      expect(entries.length === HISTORY_LIMIT, `History holds ${entries.length} steps after the edit, not ${HISTORY_LIMIT}`);
      expect(
        entries[entries.length - 1]?.revision === target && entries[entries.length - 1]?.applied,
        'the edit is not History’s last applied step'
      );
      expect(!entries.some((e) => e.id === oldest), 'History kept its oldest step past its limit');
    });
  },
  measure: (trace) => measureEdit(trace, 'editFullHistory')
};

// ---------------------------------------------------------------------------
// editBranded
// ---------------------------------------------------------------------------

/** The favicon `editBranded` gives the site: a picture of the size a person picks for one, its file where an import puts it. */
export const BRANDED_FAVICON = { id: 'img-perf-favicon', file: 'static/assets/perf-favicon.png', size: 256 } as const;
/** The heading font it chooses: a theme font the Business starter does not use, so choosing it copies its files into the project. */
export const BRANDED_FONT = {
  tokenId: 'font.display',
  value: "'Lora Variable', 'Lora', Georgia, 'Times New Roman', serif",
  face: /^lora-/
} as const;
/** How old the favicon's file is before the font is chosen: older than a save trusts a file's timestamps for (ProjectSession.settleMs). */
const FAVICON_AGE_MS = 3500;
const BRANDED_HEADING = 'Branded heading';
/** The website's icons drawn from the favicon (SITE_ICON_PATHS). */
const DRAWN_ICONS = ['static/apple-touch-icon.png', 'static/icon-192.png', 'static/icon-512.png', 'static/favicon.ico'];

/** The font faces the website's styles name (`url('../fonts/<file>')`) whose file names match `face`. */
export function namedFaces(css: string, face: RegExp): string[] {
  return [...css.matchAll(/url\('\.\.\/fonts\/([^'/]+)'\)/g)].map((m) => m[1]).filter((f) => face.test(f));
}

export const editBranded: Scenario = {
  name: 'editBranded',
  after: 'open',
  description:
    'Give the site a favicon and, once its file has settled, a theme font for headings it did not use (untimed); then change the home hero’s Heading in the Inspector and wait for the preview to show it: the save right after one that copied a font in, on a site with its own icons.',
  async run(ctx) {
    const { win, projectDir } = ctx;
    const snap = () => win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
    const at = (rel: string) => join(projectDir, ...rel.split('/'));
    const bytesAt = (rel: string) => (existsSync(at(rel)) ? readFileSync(at(rel)) : null);
    const apply = async (operations: unknown[], label: string) => {
      const refused = await win.evaluate(
        async ([ops, l]) => {
          const r = await (globalThis as unknown as EditorPage).builder.project.apply({ operations: ops as never }, { label: l });
          return r.ok ? null : (r.error?.message ?? 'no reason given');
        },
        [operations, label] as const
      );
      expect(refused === null, `${label} was refused: ${refused}`);
    };
    const first = await snap();
    expect(first, 'no project is open');
    // Not timed. The favicon: its file written where an import puts it, its record added and chosen as one change, then
    // left until every icon drawn from it is on disk.
    const monogram = DRAWN_ICONS.map(bytesAt);
    const picture = fixturePng(1, BRANDED_FAVICON.size, BRANDED_FAVICON.size);
    mkdirSync(dirname(at(BRANDED_FAVICON.file)), { recursive: true });
    writeFileSync(at(BRANDED_FAVICON.file), picture);
    const writtenAt = Date.now();
    const record = {
      id: BRANDED_FAVICON.id,
      name: 'Benchmark favicon',
      file: BRANDED_FAVICON.file,
      mime: 'image/png',
      bytes: picture.length,
      width: BRANDED_FAVICON.size,
      height: BRANDED_FAVICON.size,
      hash: createHash('sha256').update(picture).digest('hex'),
      kind: 'image',
      createdAt: ASSET_GROWN_AT
    };
    await apply(
      [
        { type: 'asset.add', asset: record },
        { type: 'site.update', favicon: BRANDED_FAVICON.id }
      ],
      'Benchmark favicon'
    );
    let drawn: Array<Buffer | null> = [];
    for (let i = 0; i < 120; i++) {
      drawn = DRAWN_ICONS.map(bytesAt);
      if (drawn.every((b, k) => b && !(monogram[k] && b.equals(monogram[k])))) break;
      await sleep(250);
    }
    const undrawn = DRAWN_ICONS.filter((_, k) => !drawn[k] || (monogram[k] && drawn[k]!.equals(monogram[k]!)));
    expect(!undrawn.length, `the site’s icons were not drawn from its new favicon within 30 s: ${undrawn.join(', ')}`);
    await settledAgain(ctx);
    // The font, once the favicon's file is as old as a person's: its save copies the font's files in.
    await sleep(Math.max(0, writtenAt + FAVICON_AGE_MS - Date.now()));
    const before = (await snap())!;
    await apply([{ type: 'token.set', tokenId: BRANDED_FONT.tokenId, value: BRANDED_FONT.value }], 'Benchmark font');
    const shown = await ctx.waitTrace((t) => !!t.first('canvas.revisionApplied', atRevision(before.revision + 1)), 30_000);
    expect(shown.first('canvas.revisionApplied', atRevision(before.revision + 1)), 'the canvas did not show the font change within 30 s');
    // Every face of the font the website's styles name, copied in as its theme's own file.
    const faces = namedFaces(bytesAt(`${STYLES_DIR}/tokens.css`)?.toString('utf8') ?? '', BRANDED_FONT.face);
    expect(faces.length, 'the website’s styles name no face of the heading font');
    const pack = join(ROOT, 'resources', 'packs', before.state.site.themeId, 'fonts');
    const copied = new Map<string, Buffer>();
    for (const f of faces) {
      const got = bytesAt(`${FONTS_DIR}/${f}`);
      const want = existsSync(join(pack, f)) ? readFileSync(join(pack, f)) : null;
      expect(got && want && got.equals(want), `the heading font’s face ${f} was not copied into the project as its theme’s file`);
      copied.set(f, got);
    }
    await editHeroHeading(ctx, 'editBranded', BRANDED_HEADING, (after) => {
      expect(after.state.site.favicon === BRANDED_FAVICON.id, 'the site lost its favicon');
      for (const [f, bytes] of copied)
        expect(bytesAt(`${FONTS_DIR}/${f}`)?.equals(bytes), `the heading font’s face ${f} in the project changed with the edit`);
      for (const [k, rel] of DRAWN_ICONS.entries()) expect(bytesAt(rel)?.equals(drawn[k]!), `the site’s icon ${rel} changed with the edit`);
    });
  },
  measure(trace) {
    const m = measureEdit(trace, 'editBranded');
    // The favicon's file read and its bytes hashed by the edit's publication, which changed neither it nor any font.
    // Only from a build that counts them: the publications before the edit read the favicon's new file at least once.
    const startMain = m.need('scenario.start (main)', trace.first('scenario.start', forScenario('editBranded', 'main')));
    if (!(counter(startMain, 'favicon.read') > 0)) m.need('favicon.read (counted before the edit)', undefined);
    const begin = trace.first('scenario.start', forScenario('editBranded', 'renderer'));
    const req = trace.first('edit.requested', inProc('renderer'), begin?.t ?? Infinity);
    const target = typeof req?.attrs?.revision === 'number' ? req.attrs.revision + 1 : NaN;
    const applied = trace.first('controller.apply', atRevision(target), req?.t ?? Infinity);
    const publish = trace.first('session.publish', inProc('main'), req?.t ?? Infinity, applied?.t ?? -Infinity);
    if (publish) {
      m.count('editBranded.publishFaviconReads', delta(publish, 'favicon.read'));
      m.count('editBranded.publishFaviconBytesHashed', delta(publish, 'favicon.hashedBytes'), 'bytes');
    }
    return m;
  }
};

// ---------------------------------------------------------------------------
// history
// ---------------------------------------------------------------------------

/** The windows `history` times, in the order it makes them. */
export const HISTORY_WINDOWS = ['undo', 'redo', 'restore'] as const;
export type HistoryWindow = (typeof HISTORY_WINDOWS)[number];
/** The version `history` saves before its edit and restores last, and the label of that edit's step. */
export const HISTORY_VERSION = 'Benchmark version';
export const HISTORY_EDIT_LABEL = 'Benchmark history edit';
export const HISTORY_HEADING = 'History heading';

/** The phase mark that ends each window (the next one starts at it, or at `scenario.end` for the last). */
const HISTORY_PHASES: Record<HistoryWindow, [start: string, end: string]> = {
  undo: ['undo', 'undone'],
  redo: ['redo', 'redone'],
  restore: ['restore', 'restored']
};

/**
 * Take a step back and forward, and put a saved version back (#967): what each change sends the editor and costs it to
 * take in, against what the same edit costs (`edit`). Not timed: a version saved of the project as it is, the hero's
 * Heading changed through the editor's API (one step of History, the preview showing it), and the hero selected in
 * Layers with the Inspector showing it, as `edit` leaves it. Timed, each to the preview showing it: Undo in the
 * toolbar, then Redo, then, from History's Saved versions (opened and the version reviewed untimed), Restore.
 */
export const history: Scenario = {
  name: 'history',
  after: 'open',
  description:
    'Save a version and change the home hero’s Heading (untimed); then Undo, Redo, and restore the version from History, each to the preview showing it.',
  async run(ctx) {
    const { win, fixture } = ctx;
    const scenario = 'history';
    const heading = `${HISTORY_HEADING} ${ctx.iteration}`;
    const snapshot = () => win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
    const first = await snapshot();
    expect(first, 'no project is open');
    const original = findHeading(first.state.pages[fixture.homePageId], fixture.heroId)?.heading;
    expect(typeof original === 'string' && original !== heading, 'the home hero has no heading to change');
    const saved = await win.evaluate(([name, key]) => (globalThis as unknown as EditorPage).builder.project.saveVersion(name, key), [
      HISTORY_VERSION,
      first.workspaceKey ?? ''
    ] as const);
    expect(saved.ok, `the version could not be saved: ${saved.message ?? 'no reason given'}`);
    const edited = await win.evaluate(
      ([pageId, nodeId, value, label]) =>
        (globalThis as unknown as EditorPage).builder.project.apply(
          { operations: [{ type: 'instance.setProp', owner: { kind: 'page', id: pageId }, nodeId, prop: 'heading', value }] },
          { label }
        ),
      [fixture.homePageId, fixture.heroId, heading, HISTORY_EDIT_LABEL] as const
    );
    expect(edited.ok, `the edit was refused: ${edited.error?.message ?? 'no reason given'}`);
    const base = (await snapshot())!.revision;
    await ctx.waitTrace((t) => !!t.first('canvas.revisionApplied', atRevision(base)), 30_000);
    await preview(win).getByRole('heading', { name: heading, exact: true, level: 1 }).first().waitFor({ timeout: 60_000 });
    const hero = win.getByRole('treeitem', { name: HERO_NAME }).first();
    if (!(await hero.isVisible())) await win.getByRole('button', { name: 'Layers', exact: true }).first().click();
    await hero.click();
    await showRailView(win, 'inspect');
    await win.getByRole('textbox', { name: 'Heading', exact: true }).first().waitFor({ timeout: 15_000 });
    await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));

    /** The change made `target` and shows `want`: in the project, on disk and in the preview. */
    const landed = async (what: string, target: number, want: string) => {
      // The canvas reporting the revision applied, or 30 s: a change that never came is told by the checks below.
      await ctx.waitTrace((t) => !!t.first('canvas.revisionApplied', atRevision(target)), 30_000);
      const now = await snapshot();
      expect(now && now.revision === target, `${what} left the project at revision ${now?.revision}, not ${target}`);
      expect(
        findHeading(now.state.pages[fixture.homePageId], fixture.heroId)?.heading === want,
        `after ${what} the project does not hold “${want}” on the home hero`
      );
      const doc = join(ctx.projectDir, 'siteorigin', 'pages', `${fixture.homePageId}.json`);
      const disk = existsSync(doc) ? (JSON.parse(readFileSync(doc, 'utf8')) as unknown) : null;
      expect(findHeading(disk, fixture.heroId)?.heading === want, `after ${what} the home page’s document on disk does not hold “${want}”`);
      await preview(win).getByRole('heading', { name: want, exact: true, level: 1 }).first().waitFor({ timeout: 60_000 });
      // And the editor's own copy: the Inspector, showing the hero, holds it too (a copy that missed the change would not).
      const field = win.getByRole('textbox', { name: 'Heading', exact: true }).first();
      let shown = await field.inputValue();
      for (let i = 0; shown !== want && i < 50; i++) shown = (await sleep(100), await field.inputValue());
      expect(shown === want, `after ${what} the Inspector shows “${shown}”, not “${want}”`);
      return now;
    };

    await ctx.mark('scenario.start', { scenario });
    await ctx.mark('scenario.phase', { scenario, phase: 'undo', target: base + 1 });
    await win.getByRole('button', { name: `Undo ${HISTORY_EDIT_LABEL}`, exact: true }).click();
    await landed('Undo', base + 1, original!);
    await sleep(ctx.settleMs);
    await ctx.mark('scenario.phase', { scenario, phase: 'undone' });

    await ctx.mark('scenario.phase', { scenario, phase: 'redo', target: base + 2 });
    await win.getByRole('button', { name: `Redo ${HISTORY_EDIT_LABEL}`, exact: true }).click();
    await landed('Redo', base + 2, heading);
    await sleep(ctx.settleMs);
    await ctx.mark('scenario.phase', { scenario, phase: 'redone' });

    // Not timed: History opened on its saved versions, and what restoring the version changes reviewed.
    const dialog = win.getByRole('dialog', { name: 'History' });
    await win.locator('.toolbar-project').click();
    await win.locator('[role="menu"] [role^="menuitem"]', { hasText: 'Version history…' }).click();
    await dialog.getByRole('tab', { name: 'Saved versions' }).click();
    await dialog.getByRole('button', { name: `Restore “${HISTORY_VERSION}”…`, exact: true }).click();
    await dialog.getByTestId('version-review').waitFor({ timeout: 30_000 });
    const ready = await dialog
      .locator('[data-testid="restore-version"]:enabled')
      .waitFor({ timeout: 30_000 })
      .then(
        () => true,
        () => false
      );
    expect(
      ready,
      `the version could not be restored: ${(
        await dialog
          .getByTestId('version-review')
          .innerText()
          .catch(() => '')
      )
        .replace(/\s+/g, ' ')
        .slice(0, 300)}`
    );
    await sleep(ctx.settleMs);
    await ctx.mark('scenario.phase', { scenario, phase: 'restore', target: base + 3 });
    await dialog.getByTestId('restore-version').click();
    await dialog.waitFor({ state: 'detached', timeout: 60_000 });
    const after = await landed('restoring the version', base + 3, original!);
    const versions = after.versions?.list ?? [];
    expect(
      versions.some((v) => v.name === HISTORY_VERSION) && versions.some((v) => v.auto),
      'restoring did not keep the work it replaced as a version of its own'
    );
    await sleep(ctx.settleMs);
    await ctx.mark('scenario.phase', { scenario, phase: 'restored' });
    await ctx.mark('scenario.end', { scenario });
    await ctx.waitTrace(
      (t) => !!t.first('scenario.end', forScenario(scenario, 'renderer')) && !!t.first('scenario.end', forScenario(scenario, 'main'))
    );
  },
  measure(trace) {
    const m = new Collector();
    const scenario = 'history';
    const phase = (name: string, proc: 'main' | 'renderer') =>
      m.need(
        `scenario.phase ${name} (${proc})`,
        trace.first('scenario.phase', (r) => r.proc === proc && r.attrs?.scenario === scenario && r.attrs?.phase === name)
      );
    for (const w of HISTORY_WINDOWS) {
      const name = (metric: string) => `${scenario}.${w}.${metric}`;
      const [open, close] = HISTORY_PHASES[w];
      const from = phase(open, 'renderer');
      const to = phase(close, 'renderer');
      const fromMain = phase(open, 'main');
      const toMain = phase(close, 'main');
      const target = typeof from?.attrs?.target === 'number' ? from.attrs.target : NaN;
      const at = fromMain?.t ?? Infinity;
      const changed = m.need(`session.changed (${w})`, trace.first('session.changed', atRevision(target), at, toMain?.t));
      const sentAt = m.need(`controller.snapshotSent (${w})`, trace.first('controller.snapshotSent', atRevision(target), at, toMain?.t));
      const received = m.need(
        `renderer.snapshotReceived (${w})`,
        trace.first('renderer.snapshotReceived', atRevision(target), from?.t ?? Infinity, to?.t)
      );
      const committed = m.need(`renderer.commit (${w})`, trace.first('renderer.commit', atRevision(target), from?.t ?? Infinity, to?.t));
      const shown = m.need(
        `canvas.revisionApplied (${w})`,
        trace.first('canvas.revisionApplied', atRevision(target), from?.t ?? Infinity, to?.t)
      );
      m.since(name('changed'), from, changed);
      m.since(name('changedToSent'), changed, sentAt);
      m.since(name('sentToReceived'), sentAt, received);
      m.since(name('receivedToCommit'), received, committed);
      m.since(name('rendererCommit'), from, committed);
      m.since(name('previewApplied'), from, shown);
      // Everything the editor was sent from the window's start to its end, the version list's own updates included.
      const sent = trace.all('controller.snapshotSent', inProc('main'), at, toMain?.t ?? -Infinity);
      m.count(name('snapshotsSent'), sent.length);
      bytesSent(m, name('snapshotBytes'), sent);
      commits(m, trace, name('rendererCommits'), from, to);
      entryWalks(m, name('siteEntryWalks'), from, to);
      m.ms(name('mainStallMax'), stallMax(trace, fromMain, toMain));
    }
    return m;
  }
};

// ---------------------------------------------------------------------------
// versions
// ---------------------------------------------------------------------------

/** How many versions of each kind `versions` saves (untimed, an edit before each) before its timed ones. */
export const VERSIONS_SAVED_BEFORE = 8;
/** The windows `versions` times, in the order it makes them. */
export const VERSIONS_WINDOWS = ['save', 'saveGit', 'reopen'] as const;
export type VersionsWindow = (typeof VERSIONS_WINDOWS)[number];
/** Longer than the versions Git worker is left idle before it is stopped (src/main/git/client.ts, 30 s). */
const GIT_WORKER_IDLE_MS = 32_000;
/** The counters each window reports, from the main process's marks at its edges. */
const VERSIONS_COUNTERS: Array<[metric: string, counter: string, unit: 'count' | 'bytes']> = [
  ['filesHashed', 'snapshot.filesHashed', 'count'],
  ['bytesHashed', 'snapshot.bytesHashed', 'bytes'],
  ['snapshotStats', 'snapshot.stats', 'count'],
  ['mediaReads', 'media.reads', 'count'],
  ['mediaReadBytes', 'media.readBytes', 'bytes'],
  ['gitSourceFiles', 'versions.gitSourceFiles', 'count'],
  ['gitSourceBytes', 'versions.gitSourceBytes', 'bytes'],
  ['gitStats', 'versions.gitStats', 'count'],
  ['objectStats', 'versions.objectStats', 'count'],
  ['durableWrites', 'fs.durableWrites', 'count']
];
const atVersionsPhase = (window: string, edge: 'start' | 'end', proc: 'main' | 'renderer') => (r: PerfRecord) =>
  r.proc === proc && r.attrs?.scenario === 'versions' && r.attrs?.window === window && r.attrs?.edge === edge;

/** Bytes of every file under a folder (links not followed). */
function bytesUnder(dir: string): number {
  let n = 0;
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true }))
    if (e.isFile()) n += statSync(join(e.parentPath, e.name)).size;
  return n;
}

/**
 * Saved versions on a project with many of them and a library of large photos: what saving one costs in the plain
 * store (the default) and in the project's Git history, and what opening the project costs its versions store. Not
 * timed: the library's 20 photos of 12 megapixels added, then 8 versions saved in the plain store and 8 with Git
 * snapshots on, the home hero's Heading changed before each, so the stores grow as a person's do; before each timed
 * save one photo is rewritten in place with other bytes of the same size and left to settle, so a save that reused
 * what it knew of that file without reading it would record bytes the file no longer holds. Timed: `save` (Save
 * version, plain), `saveGit` (Save version with Git snapshots on, once the Git worker has been idle long enough to
 * stop, as an occasional save finds it), and `reopen` (the project, closed untimed, opened again from Welcome, to
 * the canvas). Checks: every version saved; each timed one holds every photo as it is on disk (the Git one with its object
 * in the repository); after the reopen, the list is whole and the history's size is the repository's on disk.
 */
export const versionsScenario: Scenario = {
  name: 'versions',
  after: 'open',
  deadlineMs: 10 * 60_000,
  description: `Saved versions with a library of 20 large photos: ${VERSIONS_SAVED_BEFORE} saved in the plain store and ${VERSIONS_SAVED_BEFORE} in Git (untimed, an edit before each), then a plain Save version, a Git Save version once the Git worker has stopped, and the project reopened from Welcome once closed, each timed.`,
  async run(ctx) {
    const { win, projectDir, fixture } = ctx;
    const scenario = 'versions';
    const at = (rel: string) => join(projectDir, ...rel.split('/'));
    const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    const blobOid = (b: Buffer) => createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
    const first = await snapshotOf(win);
    expect(first, 'no project is open');
    const key = first.workspaceKey ?? '';
    const apply = async (operations: unknown[], label: string) => {
      const r = await win.evaluate(
        async ([ops, l]) => {
          const x = await (globalThis as unknown as EditorPage).builder.project.apply({ operations: ops as never }, { label: l });
          return x.ok ? { revision: x.revision } : { error: x.error?.message ?? 'no reason given' };
        },
        [operations, label] as const
      );
      if ('error' in r) throw new PredicateError(`${label} was refused: ${r.error}`);
      return r.revision as number;
    };
    const heading = (value: string) =>
      apply(
        [{ type: 'instance.setProp', owner: { kind: 'page', id: fixture.homePageId }, nodeId: fixture.heroId, prop: 'heading', value }],
        'Benchmark versions edit'
      );
    const save = async (name: string) => {
      const r = await win.evaluate(([n, k]) => (globalThis as unknown as EditorPage).builder.project.saveVersion(n, k), [
        name,
        key
      ] as const);
      expect(r.ok && r.id, `the version “${name}” could not be saved: ${r.message ?? 'no reason given'}`);
      return r.id;
    };
    const setGit = (on: boolean) =>
      win.evaluate((v) => (globalThis as unknown as EditorPage).builder.app.setSettings({ gitSnapshots: v } as never), on);
    const rows = () =>
      (
        JSON.parse(readFileSync(join(projectDir, '.siteorigin', 'versions', 'versions.json'), 'utf8')) as {
          versions: Array<{ id: string; name: string; media: Record<string, string | null>; git?: { commit: string } }>;
        }
      ).versions;
    // A photo rewritten in place (the same file, the same size, other bytes), then left as long as a person's are.
    const rewrite = async (file: string) => {
      const bytes = readFileSync(at(file));
      for (let i = bytes.length - 64; i < bytes.length - 2; i++) bytes[i] ^= 0x5a;
      writeFileSync(at(file), bytes);
      await sleep(FILES_SETTLE_MS);
    };
    /** The timed version `id` holds every library photo as it is on disk now; a Git one has each photo's object. */
    const holdsLibrary = (id: string, git: boolean, photos: string[]) => {
      const row = rows().find((v) => v.id === id);
      expect(row, `the version ${id} is not in the list`);
      expect(!!row.git === git, git ? 'the version was not saved to Git' : 'the version was saved to Git with Git snapshots off');
      for (const file of photos) {
        const bytes = readFileSync(at(file));
        expect(row.media[file] === sha(bytes), `the version holds ${file} as ${row.media[file]}, not as it is on disk`);
        if (git) {
          const oid = blobOid(bytes);
          expect(
            existsSync(join(projectDir, '.siteorigin', 'versions.git', 'objects', oid.slice(0, 2), oid.slice(2))),
            `the version history has no object of ${file} as it is on disk`
          );
        }
      }
    };

    // Not timed: the library's photos where an import stores them, added as one change and left to settle.
    const library = await libraryPhotos();
    const records = library.photos.map((p, n) => {
      mkdirSync(dirname(at(p.file)), { recursive: true });
      writeFileSync(at(p.file), p.bytes);
      const [w, h] = p.turned ? [PHOTO_HEIGHT, PHOTO_WIDTH] : [PHOTO_WIDTH, PHOTO_HEIGHT];
      return {
        id: libraryPhotoId(n + 1),
        name: p.name,
        file: p.file,
        mime: 'image/jpeg',
        bytes: p.bytes.length,
        width: w,
        height: h,
        hash: sha(p.bytes),
        kind: 'image',
        createdAt: PHOTO_READS_ADDED_AT
      };
    });
    await apply(
      records.map((asset) => ({ type: 'asset.add', asset })),
      'Benchmark library photos'
    );
    const photos = library.photos.map((p) => p.file);
    await sleep(FILES_SETTLE_MS);
    await setGit(false);
    for (let i = 1; i <= VERSIONS_SAVED_BEFORE; i++) {
      await heading(`Plain version heading ${i}`);
      await save(`Benchmark plain ${i}`);
    }
    await heading(`Plain version heading timed`);
    await rewrite(photos[0]);
    await settledAgain(ctx);

    await ctx.mark('scenario.start', { scenario });
    await ctx.mark('versions.window', { scenario, window: 'save', edge: 'start' });
    const plain = await save('Benchmark plain timed');
    await ctx.mark('versions.window', { scenario, window: 'save', edge: 'end' });
    holdsLibrary(plain, false, photos);

    // Not timed: Git snapshots on, and versions saved in Git.
    await setGit(true);
    for (let i = 1; i <= VERSIONS_SAVED_BEFORE; i++) {
      await heading(`Git version heading ${i}`);
      await save(`Benchmark Git ${i}`);
    }
    // The heading the fixture opens with again, which the reopen looks for.
    await heading(fixture.heading);
    await rewrite(photos[1]);
    await settledAgain(ctx);
    await sleep(GIT_WORKER_IDLE_MS);
    await ctx.mark('versions.window', { scenario, window: 'saveGit', edge: 'start' });
    const git = await save('Benchmark Git timed');
    await ctx.mark('versions.window', { scenario, window: 'saveGit', edge: 'end' });
    holdsLibrary(git, true, photos);
    const listed = rows().length;
    await sleep(ctx.settleMs);

    // Not timed: the project closed, back to Welcome.
    const closed = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.projects.close());
    expect(closed.ok, 'the project did not close');
    await win.locator('.welcome').waitFor({ timeout: 60_000 });
    await sleep(ctx.settleMs);
    await ctx.mark('versions.window', { scenario, window: 'reopen', edge: 'start' });
    await openFromWelcome(ctx);
    await ctx.mark('versions.window', { scenario, window: 'reopen', edge: 'end' });
    // What the versions take is measured once the editor has the project (#4398): its figures are compared once known.
    let reopened = await snapshotOf(win);
    for (let i = 0; i < 600 && reopened?.versions?.sizesPending; i++) {
      await sleep(50);
      reopened = await snapshotOf(win);
    }
    expect(reopened && reopened.dir === projectDir && !reopened.readOnly, 'the project did not open again, writable');
    const info = reopened.versions;
    expect(info && !info.problem, `the saved versions could not be read after the reopen: ${info?.problem ?? 'none listed'}`);
    expect(info.list.length === listed, `the reopened project lists ${info.list.length} versions, not ${listed}`);
    const history = bytesUnder(join(projectDir, '.siteorigin', 'versions.git'));
    expect(
      info.historyBytes === history,
      `the reopened project says its version history takes ${info.historyBytes} bytes, not the ${history} it takes on disk`
    );
    await ctx.mark('scenario.end', { scenario });
    await ctx.waitTrace(
      (t) => !!t.first('scenario.end', forScenario(scenario, 'renderer')) && !!t.first('scenario.end', forScenario(scenario, 'main'))
    );
  },
  measure(trace) {
    const m = new Collector();
    for (const w of VERSIONS_WINDOWS) {
      const from = m.need(`versions.window ${w} start (renderer)`, trace.first('versions.window', atVersionsPhase(w, 'start', 'renderer')));
      const to = m.need(`versions.window ${w} end (renderer)`, trace.first('versions.window', atVersionsPhase(w, 'end', 'renderer')));
      const fromMain = m.need(`versions.window ${w} start (main)`, trace.first('versions.window', atVersionsPhase(w, 'start', 'main')));
      const toMain = m.need(`versions.window ${w} end (main)`, trace.first('versions.window', atVersionsPhase(w, 'end', 'main')));
      m.since(`versions.${w}.ms`, from, to);
      if (fromMain && toMain)
        for (const [metric, name, unit] of VERSIONS_COUNTERS)
          m.count(`versions.${w}.${metric}`, counter(toMain, name) - counter(fromMain, name), unit);
      m.ms(`versions.${w}.mainStallMax`, stallMax(trace, fromMain, toMain));
      if (w === 'reopen')
        m.span(
          'versions.reopen.load',
          m.need('versions.load (reopen)', trace.first('versions.load', inProc('main'), fromMain?.t ?? Infinity, toMain?.t))
        );
      if (w === 'saveGit') {
        const within = (name: string) => m.need(`${name} (saveGit)`, trace.first(name, inProc('main'), fromMain?.t ?? Infinity, toMain?.t));
        m.span('versions.saveGit.capture', within('versions.capture'));
        m.span('versions.saveGit.gitWrite', within('versions.gitWrite'));
        m.span('versions.saveGit.measureGit', within('versions.measureGit'));
      }
    }
    return m;
  }
};

// ---------------------------------------------------------------------------
// ai
// ---------------------------------------------------------------------------

/** Pages the scripted run changes directly (the first that have a placement with a Heading), and pages its request names besides. */
export const AI_EDITED_PAGES = 3;
export const AI_NAMED_PAGES = 4;
/** The brand colour the run sets: a change every page shows. */
export const AI_BRAND = '#1f3a8a';
export const aiHeading = (heading: string) => `${heading} (sharper)`;
const AI_RUN_MS = 240_000;

export interface AiPlan {
  /** The pages it edits: each's first section repeated (so a page loaded before the change is missing a section) and its first Heading changed. */
  edited: Array<{ pageId: string; title: string; nodeId: string; heading: string; firstRoot: string }>;
  /** The pages the request names, which the preview check samples for the brand colour. */
  named: Array<{ pageId: string; title: string }>;
  request: string;
  operations: unknown[];
}

/** What the scripted run asks for and does, from the project as it is before the request. */
export function aiPlan(state: ProjectState): AiPlan {
  const order = state.site.pageOrder.filter((id) => Object.hasOwn(state.pages, id));
  const edited = order
    .map((pageId) => ({ pageId, page: state.pages[pageId], hero: findHeading(state.pages[pageId]) }))
    .filter((p) => p.hero && p.page.rootIds.length)
    .slice(0, AI_EDITED_PAGES)
    .map(({ pageId, page, hero }) => ({ pageId, title: page.title, nodeId: hero!.id, heading: hero!.heading, firstRoot: page.rootIds[0] }));
  const named = order
    .filter((id) => !edited.some((e) => e.pageId === id))
    .slice(0, AI_NAMED_PAGES)
    .map((pageId) => ({ pageId, title: state.pages[pageId].title }));
  const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
  const request = `Give the site a deeper brand colour, and on ${list(edited.map((e) => e.title))} repeat the opening section and sharpen its heading.${named.length ? ` Check that ${list(named.map((n) => n.title))} still look right.` : ''}`;
  const operations = [
    { type: 'token.set', tokenId: 'color.brand', value: AI_BRAND },
    ...edited.flatMap((e) => [
      { type: 'node.duplicate', owner: { kind: 'page', id: e.pageId }, nodeId: e.firstRoot },
      { type: 'instance.setProp', owner: { kind: 'page', id: e.pageId }, nodeId: e.nodeId, prop: 'heading', value: aiHeading(e.heading) }
    ])
  ];
  return { edited, named, request, operations };
}

/** One reply carrying several native tool calls, as a model asking for independent reads at once sends them. */
export function toolCallsReply(calls: Array<{ id: string; name: string; args: unknown }>): MockReply {
  return {
    frames: [
      sseChunk({ role: 'assistant', content: null }),
      ...calls.flatMap((c, index) => [
        sseChunk({ tool_calls: [{ index, id: c.id, type: 'function', function: { name: c.name, arguments: '' } }] }),
        sseChunk({ tool_calls: [{ index, function: { arguments: JSON.stringify(c.args) } }] })
      ]),
      sseChunk({}, 'tool_calls'),
      DONE
    ]
  };
}

/** A measurement of a page for the assistant: main's request and answer, and the loads of the page for it (its hidden windows', #4279). */
export interface AiMeasurement {
  start: number;
  end: number;
  ok: boolean;
  /** The project revision the page was checked at, as main asked. */
  revision: number;
  /** When the page answered its last load. */
  answered: number;
  /** Before the first load: any wait for the preview, and for a window to load the page in. */
  settleMs: number;
  /** Each load's frame set going until the page said it was ready, added up. */
  loadMs: number;
  /** Each ready page until it answered (or its deadline), added up. */
  measureMs: number;
  /** Of that, what the page waited for before measuring (each load's, added up): its images, its web fonts, then a frame. */
  waitImagesMs: number;
  waitFontsMs: number;
  waitFrameMs: number;
  /** A second load because the first looked behind, and the wait before it. */
  retried: boolean;
  retryWaitMs: number;
}

/** Every measurement main made in [from, to], each with its loads; null when a load's marks are missing. */
export function aiMeasurements(trace: Trace, from: number, to: number): AiMeasurement[] | null {
  const out: AiMeasurement[] = [];
  for (const r of trace.all('ai.inspect', inProc('main'), from, to)) {
    const req = r.attrs?.req;
    const start = r.t - (r.ms ?? NaN);
    const mine = (name: string) => trace.all(name, (x) => x.proc === 'main' && x.attrs?.req === req);
    const loads = mine('inspect.load');
    const ready = mine('inspect.ready');
    const done = mine('inspect.done');
    if (!loads.length || done.length !== loads.length || loads.length > 2) return null;
    const at = (xs: PerfRecord[], attempt: number) => xs.find((x) => x.attrs?.attempt === attempt);
    let loadMs = 0;
    let measureMs = 0;
    const waits = { images: 0, fonts: 0, frame: 0 };
    for (const l of loads) {
      const attempt = l.attrs?.attempt as number;
      const d = at(done, attempt);
      const rd = at(ready, attempt);
      if (!d) return null;
      // A page that never said it was ready spent its whole time loading.
      loadMs += (rd ?? d).t - l.t;
      measureMs += rd ? d.t - rd.t : 0;
      // A page that answered nothing of its waits (an error) waited for none of them.
      for (const k of ['images', 'fonts', 'frame'] as const) if (typeof d.attrs?.[k] === 'number') waits[k] += d.attrs[k] as number;
    }
    const first = at(loads, 1);
    const second = at(loads, 2);
    if (!first) return null;
    out.push({
      start,
      end: r.t,
      ok: r.attrs?.ok === true,
      revision: typeof r.attrs?.revision === 'number' ? r.attrs.revision : NaN,
      answered: at(done, loads.length)?.t ?? NaN,
      settleMs: first.t - start,
      loadMs,
      measureMs,
      waitImagesMs: waits.images,
      waitFontsMs: waits.fonts,
      waitFrameMs: waits.frame,
      retried: !!second,
      retryWaitMs: second ? second.t - (at(done, 1)?.t ?? NaN) : 0
    });
  }
  return out;
}

/** A run's measurements, and those made by its page checks the model asked for, before its batch landed and at its finish. */
export function aiPhases(
  trace: Trace,
  run: PerfRecord
): {
  all: AiMeasurement[];
  tool: AiMeasurement[];
  baseline: AiMeasurement[];
  final: AiMeasurement[];
  baselines: PerfRecord[];
  finals: PerfRecord[];
} | null {
  const from = run.t - (run.ms ?? NaN);
  const all = aiMeasurements(trace, from, run.t);
  if (!all) return null;
  const within = (spans: PerfRecord[]) => (x: AiMeasurement) => spans.some((s) => x.start >= s.t - (s.ms ?? 0) && x.end <= s.t);
  const baselines = trace.all('ai.baselines', inProc('main'), from, run.t);
  const finals = trace.all('ai.finalCheck', inProc('main'), from, run.t);
  const inspectTools = trace.all('ai.tool', (r) => r.proc === 'main' && r.attrs?.tool === 'inspect_layout', from, run.t);
  return {
    all,
    tool: all.filter(within(inspectTools)),
    baseline: all.filter(within(baselines)),
    final: all.filter(within(finals)),
    baselines,
    finals
  };
}

/** How long at least one of these stretches was under way: overlapping ones count once. */
export function coveredMs(stretches: Array<{ start: number; end: number }>): number {
  let total = 0;
  let reach = -Infinity;
  for (const s of [...stretches].sort((a, b) => a.start - b.start)) {
    if (s.end <= reach) continue;
    total += s.end - Math.max(s.start, reach);
    reach = s.end;
  }
  return total;
}

/** The latest conversation saved for this project that holds `request`, with its last message. */
function savedRun(chatDir: string, request: string): ChatMessage | null {
  if (!existsSync(chatDir)) return null;
  for (const f of readdirSync(chatDir).filter((n) => n.endsWith('.json'))) {
    const conv = JSON.parse(readFileSync(join(chatDir, f), 'utf8')) as Conversation;
    const i = conv.messages.findIndex((m) => m.role === 'user' && m.text === request);
    if (i >= 0) return conv.messages.at(-1) ?? null;
  }
  return null;
}

export const ai: Scenario = {
  name: 'ai',
  after: 'open',
  description:
    'Ask the assistant (a scripted model) for a site-wide change: one turn of reads and page checks together, one batch of changes, and the preview check before it finishes.',
  deadlineMs: AI_RUN_MS + 60_000,
  async run(ctx) {
    const { win } = ctx;
    const server = await new MockOpenAIServer().start();
    try {
      // The scripted model in native tool mode, which may ask for several calls at once; set untimed, as the reload is.
      await win.evaluate(
        (url) =>
          (globalThis as unknown as EditorPage).builder.app.setSettings({
            ai: {
              provider: 'local',
              models: { local: 'test-model' },
              local: { baseURL: url, allowRemote: false, toolMode: 'native', contextWindow: 131_072 }
            }
          } as never),
        server.baseURL
      );
      await win.reload();
      await win.locator('.editor').waitFor({ timeout: 60_000 });
      await preview(win).locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 60_000 });
      await showAi(win);
      await composer(win).waitFor({ timeout: 15_000 });
      // An edit of the whole site, as a person picks it in the composer.
      const ask = win.getByRole('button', { name: /^What your next message does: Ask/ });
      if (await ask.count()) {
        await ask.first().click();
        await win.getByRole('menuitemradio', { name: /^Edit/ }).click();
      }
      await win
        .getByRole('button', { name: /^What the AI may change:/ })
        .first()
        .click();
      await win
        .getByRole('menuitemradio', { name: /^Whole site/ })
        .or(win.getByRole('menuitem', { name: /^Whole site/ }))
        .first()
        .click();
      await expectChip(win);
      const before = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
      expect(before, 'no project is open');
      const plan = aiPlan(before.state);
      expect(plan.edited.length > 0, 'the fixture has no page with a Heading to change');
      await composer(win).fill(plan.request);
      // Choosing the mode and scope saves the workspace 300 ms later: that lands before the request is sent.
      await sleep(WORKSPACE_SAVE_WAIT_MS);
      // Reads and page checks in one response, then one batch of changes, then the answer.
      server.script(
        toolCallsReply([
          ...plan.edited.map((e, i) => ({ id: `call_read${i}`, name: 'read_page', args: { pageId: e.pageId } })),
          ...plan.edited.map((e, i) => ({
            id: `call_inspect${i}`,
            name: 'inspect_layout',
            args: { pageId: e.pageId, viewport: 'desktop' }
          }))
        ]),
        toolCallReply('apply_operations', { expectedRevision: before.revision, operations: plan.operations }, { id: 'call_apply' }),
        textReply('The brand colour is deeper, and those pages open with their first section twice and a sharper heading.')
      );
      // Anything the app asks the model after that (a nudge to finish) is answered as done.
      server.respond = () => textReply('Done.');
      await ctx.mark('scenario.start', { scenario: 'ai' });
      await ctx.mark('ai.requested');
      await win.keyboard.press('Enter');
      await win.waitForFunction(() => !!(globalThis as unknown as DomPage).document.querySelector('.run-strip'), undefined, {
        timeout: 30_000
      });
      await win.waitForFunction(() => !(globalThis as unknown as DomPage).document.querySelector('.run-strip'), undefined, {
        timeout: AI_RUN_MS,
        polling: 100
      });
      await ctx.mark('ai.finished');
      // The run did its job: finished, its batch landed whole, in the project, on disk and in the preview.
      const chatDir = join(ctx.projectDir, '.siteorigin', 'sessions', 'chat');
      const end = Date.now() + 15_000;
      let result = savedRun(chatDir, plan.request)?.result;
      while (!result && Date.now() < end) {
        await sleep(100);
        result = savedRun(chatDir, plan.request)?.result;
      }
      expect(result, 'the run’s result was not saved with its conversation');
      expect(result.status === 'completed', `the run ended ${result.status}: ${result.summary}`);
      // The scripted three steps and nothing more: a run that took a repair turn, or stopped short, is another run.
      const asked = server.requests.filter((q) => q.method === 'POST').length;
      expect(asked === 3, `the run asked the model ${asked} times, not 3`);
      const unchecked = (result.checks ?? []).filter((c) => /could not|couldn.t|not caught up/i.test(c.text));
      expect(!unchecked.length, `the preview check did not run on every page: ${unchecked.map((c) => c.text).join(' ')}`);
      const after = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
      expect(
        after && after.revision === before.revision + 1,
        `the run left the project at revision ${after?.revision}, not ${before.revision + 1}`
      );
      expect(
        (after.state.tokens.overrides as Record<string, unknown>)['color.brand'] === AI_BRAND,
        'the project does not hold the new brand colour'
      );
      const tokensDoc = join(ctx.projectDir, 'siteorigin', 'tokens.json');
      expect(
        existsSync(tokensDoc) && readFileSync(tokensDoc, 'utf8').includes(AI_BRAND),
        'the tokens document on disk does not hold the new brand colour'
      );
      for (const e of plan.edited) {
        const page = after.state.pages[e.pageId];
        expect(page.rootIds.length === before.state.pages[e.pageId].rootIds.length + 1, `${e.title} does not have its first section twice`);
        expect(findHeading(page, e.nodeId)?.heading === aiHeading(e.heading), `${e.title} does not hold its new heading`);
        const doc = join(ctx.projectDir, 'siteorigin', 'pages', `${e.pageId}.json`);
        const saved = existsSync(doc) ? (JSON.parse(readFileSync(doc, 'utf8')) as unknown) : null;
        expect(
          findHeading(saved, e.nodeId)?.heading === aiHeading(e.heading),
          `${e.title}’s document on disk does not hold its new heading`
        );
      }
      const home = plan.edited.find((e) => e.pageId === before.state.site.homePageId);
      if (home) await preview(win).getByText(aiHeading(home.heading), { exact: true }).first().waitFor({ timeout: 30_000 });
      // Every page the run checked, this run's (not an earlier one's in the same launch): its reads' turn checked the
      // pages it edits at desktop width; before the batch landed, each page it reaches as it was, at phone width (and
      // desktop for those its reads had not); the finish every page it changed or the request named; each answered.
      const requested = (t: Trace) => t.first('ai.requested', inProc('main'));
      const runOf = (t: Trace) => t.first('ai.run', inProc('main'), requested(t)?.t ?? Infinity);
      const t = await ctx.waitTrace((t) => !!runOf(t), 15_000);
      const run = runOf(t);
      expect(run, 'the run’s span is not in the trace');
      const phases = aiPhases(t, run);
      expect(phases, 'a measurement’s loads are missing from the trace');
      const failed = phases.all.filter((m) => !m.ok).length;
      expect(!failed, `${failed} of ${phases.all.length} measurements of the preview did not answer`);
      const [edited, named] = [plan.edited.length, plan.named.length];
      const want = { tool: edited, baseline: edited + 2 * named, final: edited + named };
      for (const k of ['tool', 'baseline', 'final'] as const)
        expect(phases[k].length === want[k], `the run made ${phases[k].length} ${k} measurements, not ${want[k]}`);
      // No page checked after the change answered before the preview had it: a check that read the page from before
      // the edit and came back at once would be fast and wrong.
      const landed = before.revision + 1;
      const published = t.first(
        'runtime.published',
        (r) => r.proc === 'main' && typeof r.attrs?.revision === 'number' && r.attrs.revision >= landed,
        run.t - (run.ms ?? 0)
      );
      const early = phases.all.filter((m) => m.revision >= landed && !(published && m.answered >= published.t));
      expect(!early.length, `${early.length} measurements after the change answered before the preview published it`);
      await sleep(ctx.settleMs);
      await ctx.mark('scenario.end', { scenario: 'ai' });
      await ctx.waitTrace(
        (t) => !!t.first('scenario.end', forScenario('ai', 'renderer')) && !!t.first('scenario.end', forScenario('ai', 'main'))
      );
    } finally {
      await server.stop();
    }
  },
  measure(trace) {
    const m = new Collector();
    const req = m.need('ai.requested (main)', trace.first('ai.requested', inProc('main')));
    const run = m.need('ai.run', trace.first('ai.run', inProc('main'), req?.t ?? Infinity));
    if (!req || !run) return m;
    const from = run.t - (run.ms ?? NaN);
    m.span('ai.runMs', run);
    m.since('ai.replyMs', req, run);
    const phases = aiPhases(trace, run);
    if (!phases) {
      m.need('inspect.load / inspect.done (a measurement’s loads)', undefined);
      return m;
    }
    const { all, baselines, finals } = phases;
    m.need('ai.baselines', baselines[0]);
    m.need('ai.finalCheck', finals[0]);
    m.count('ai.measurements', all.length);
    m.count('ai.toolMeasurements', phases.tool.length);
    m.count('ai.baselineMeasurements', phases.baseline.length);
    m.count('ai.finalMeasurements', phases.final.length);
    m.count('ai.retries', all.filter((x) => x.retried).length);
    const sum = (f: (x: AiMeasurement) => number) => all.reduce((n, x) => n + f(x), 0);
    m.ms(
      'ai.measureMsSum',
      sum((x) => x.end - x.start)
    );
    const wall = coveredMs(all);
    m.ms('ai.measureWallMs', wall);
    if (typeof run.ms === 'number' && run.ms > 0) m.share('ai.measureShare', wall / run.ms);
    m.ms('ai.settleMs', median(all.map((x) => x.settleMs)));
    m.ms('ai.loadMs', median(all.map((x) => x.loadMs)));
    m.ms('ai.measureMs', median(all.map((x) => x.measureMs)));
    m.ms('ai.waitImagesMs', median(all.map((x) => x.waitImagesMs)));
    m.ms('ai.waitFontsMs', median(all.map((x) => x.waitFontsMs)));
    m.ms('ai.waitFrameMs', median(all.map((x) => x.waitFrameMs)));
    m.ms(
      'ai.settleMsTotal',
      sum((x) => x.settleMs)
    );
    m.ms(
      'ai.loadMsTotal',
      sum((x) => x.loadMs)
    );
    m.ms(
      'ai.measureMsTotal',
      sum((x) => x.measureMs)
    );
    m.ms(
      'ai.retryWaitMsTotal',
      sum((x) => x.retryWaitMs)
    );
    m.ms(
      'ai.baselinesMs',
      baselines.reduce((n, s) => n + (s.ms ?? NaN), 0)
    );
    m.ms(
      'ai.finalCheckMs',
      finals.reduce((n, s) => n + (s.ms ?? NaN), 0)
    );
    // The turn whose response asked for several reads and page checks at once: how long it took, and its calls added up.
    const turn = m.need(
      'ai.turnTools (the turn of reads)',
      trace.all('ai.turnTools', inProc('main'), from, run.t).find((r) => typeof r.attrs?.reads === 'number' && r.attrs.reads > 1)
    );
    if (turn) {
      m.span('ai.readTurnMs', turn);
      const calls = trace.all('ai.tool', (r) => r.proc === 'main' && r.attrs?.turn === turn.attrs?.turn, from, run.t);
      m.count('ai.readTurnCalls', calls.length);
      m.ms(
        'ai.readTurnCallMsSum',
        calls.reduce((n, c) => n + (c.ms ?? NaN), 0)
      );
    }
    m.ms('ai.mainStallMax', stallMax(trace, req, run));
    return m;
  }
};

// ---------------------------------------------------------------------------
// thumbs
// ---------------------------------------------------------------------------

/** `thumbs`' windows, in the order they run: each its opening mark, the mark once its tiles are shown (fill and scroll), and its end. */
export const THUMB_WINDOWS = [
  { name: 'fill', start: 'fill', shown: 'filled', end: 'fillQuiet' },
  { name: 'edit', start: 'edit', shown: null, end: 'edited' },
  { name: 'colour', start: 'colour', shown: null, end: 'coloured' },
  { name: 'scroll', start: 'scroll', shown: 'scrolled', end: 'scrollQuiet' }
] as const;
/** A window ends once no thumbnail was asked for, answered or photographed for this long, and none is under way. */
export const THUMBS_QUIET_MS = 3500;
/** How long a window may take to go quiet. */
const THUMBS_WINDOW_MS = 180_000;
/** What `thumbs` sets the brand colour to (the Business starter's is another). */
export const THUMBS_BRAND = '#1f7a5c';
const THUMBS_HEADING = 'Thumbs heading';
/** The component `thumbs` paints on the brand colour before it starts (the fixture's first card, in view in Insert). */
export const THUMBS_BRAND_CARD = 'Fixture card 01';

const atThumbs =
  (point: string, proc: 'main' | 'renderer' = 'renderer') =>
  (r: PerfRecord): boolean =>
    r.proc === proc && r.attrs?.scenario === 'thumbs' && r.attrs?.point === point;

/** A tile of Your components in Insert as the page shows it now. */
interface ThumbTile {
  id: string;
  state: string;
  /** Its picture has loaded (rather than the sketch standing in). */
  shown: boolean;
  /** The picture shown, when asked for (thumbTiles' `pictures`); null while the sketch stands in. */
  src: string | null;
  /** Some of it is inside the part of the panel that is scrolled into view. */
  inView: boolean;
}

/**
 * Every tile of Your components in Insert, with whether it is in view in the panel's scrolling area, and with its
 * picture when `pictures` (only for the checks: a data URL a poll carries out of the page costs time in the window).
 */
function thumbTiles(win: Page, pictures = false): Promise<ThumbTile[]> {
  return win.evaluate((pictures) => {
    type Rect = { top: number; bottom: number; left: number; right: number; width: number; height: number };
    type El = {
      getBoundingClientRect(): Rect;
      parentElement: El | null;
      getAttribute(n: string): string | null;
      querySelector(s: string): (El & { complete: boolean; naturalWidth: number; currentSrc: string }) | null;
      scrollHeight: number;
      clientHeight: number;
    };
    const g = globalThis as unknown as {
      document: { querySelectorAll(s: string): Iterable<El> };
      getComputedStyle(e: El): { overflowY: string };
      innerWidth: number;
      innerHeight: number;
    };
    // No named functions in here: the script's compiler would wrap them in a helper the page does not have.
    return [...g.document.querySelectorAll('#editor-sidebar [data-definition-id]')].map((el) => {
      let scroller: El | null = null;
      for (let at = el.parentElement; at && !scroller; at = at.parentElement)
        if (/(auto|scroll)/.test(g.getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight) scroller = at;
      const r = el.getBoundingClientRect();
      const box = scroller?.getBoundingClientRect() ?? { top: 0, bottom: g.innerHeight, left: 0, right: g.innerWidth };
      const top = Math.max(r.top, box.top, 0);
      const bottom = Math.min(r.bottom, box.bottom, g.innerHeight);
      const left = Math.max(r.left, box.left, 0);
      const right = Math.min(r.right, box.right, g.innerWidth);
      const img = el.querySelector('img');
      const shown = !!img && img.complete && img.naturalWidth > 0;
      return {
        id: el.getAttribute('data-definition-id') ?? '',
        state: el.getAttribute('data-thumb') ?? '',
        shown,
        src: pictures && shown ? img!.currentSrc : null,
        inView: r.width > 0 && r.height > 0 && bottom > top && right > left
      };
    });
  }, pictures);
}

/** Wait until there are `count` tiles and every one in view shows its picture; the tiles then. */
async function thumbsShown(win: Page, count: number, what: string): Promise<ThumbTile[]> {
  const deadline = Date.now() + THUMBS_WINDOW_MS;
  for (;;) {
    const tiles = await thumbTiles(win);
    const seen = tiles.filter((t) => t.inView);
    const broken = seen.find((t) => t.state === 'failed');
    expect(!broken, `${what}: the thumbnail of ${broken?.id} could not be drawn`);
    if (tiles.length === count && seen.length && seen.every((t) => t.state === 'ready' && t.shown)) return tiles;
    expect(
      Date.now() < deadline,
      `${what}: after ${THUMBS_WINDOW_MS / 1000} s, ${tiles.length} tiles of ${count}, ${seen.filter((t) => t.shown).length} of the ${seen.length} in view with a picture`
    );
    await sleep(16);
  }
}

/** Wait until no thumbnail is being asked for or photographed and none was for THUMBS_QUIET_MS, nor since `from` (ms, Date.now). */
async function thumbsQuiet(ctx: ScenarioContext, what: string, from = Date.now()): Promise<void> {
  const deadline = Date.now() + THUMBS_WINDOW_MS;
  for (;;) {
    const t = await ctx.waitTrace(() => true, 0);
    const main = (name: string) => t.all(name, inProc('main'));
    const asked = main('thumbs.asked');
    const answered = main('thumbs.answered');
    const started = main('thumbs.captureStart');
    const shot = main('thumbs.capture');
    const last = Math.max(from, ...[asked, answered, started, shot].map((rs) => rs[rs.length - 1]?.t ?? 0));
    if (asked.length === answered.length && started.length === shot.length && Date.now() - last >= THUMBS_QUIET_MS) return;
    expect(
      Date.now() < deadline,
      `${what}: the thumbnails were still being drawn after ${THUMBS_WINDOW_MS / 1000} s (${asked.length - answered.length} asked for, ${started.length - shot.length} being photographed)`
    );
    await sleep(250);
  }
}

/** Every tile in view (there are some) shows the picture the main process has for its component as the project is now. */
async function thumbsCurrent(win: Page, what: string) {
  const seen = (await thumbTiles(win, true)).filter((t) => t.inView);
  expect(seen.length, `${what}: no tile of Your components is in view`);
  const answers = await win.evaluate(
    async (ids) => {
      const b = (globalThis as unknown as EditorPage).builder;
      const opening = (await b.project.snapshot())?.workspaceKey ?? '';
      return Promise.all(ids.map(async (id) => ({ id, answer: await b.project.componentThumb(id, opening) })));
    },
    seen.map((t) => t.id)
  );
  for (const { id, answer } of answers) {
    const shown = seen.find((t) => t.id === id)?.src;
    expect(answer.state === 'ready' && answer.url, `${what}: the main process has no picture of ${id} (${answer.state})`);
    expect(shown === answer.url, `${what}: the tile of ${id} does not show the picture of the component as it is now`);
  }
}

export const thumbs: Scenario = {
  name: 'thumbs',
  after: 'open',
  description:
    'Open Insert and show all of Your components until every tile in view has its thumbnail (from cold); with it open, change the home hero’s Heading, then the brand colour, each until the thumbnails go quiet; then scroll the panel to its end until the tiles there have theirs.',
  async run(ctx) {
    const { win, app, fixture } = ctx;
    const count = fixture.projectComponents;
    expect(
      count > 4,
      `the ${fixture.spec.name} fixture has ${count} project components: thumbs needs more than Insert shows before Show all (run it on large)`
    );
    const before = await snapshotOf(win);
    expect(before, 'no project is open');
    // A window shown or focused while thumbnails are drawn, counted from here on.
    await app.evaluate(({ app: electron, BrowserWindow }) => {
      const g = globalThis as unknown as { __perfThumbWindows?: { shown: number; focused: number } };
      if (g.__perfThumbWindows) return;
      const seen = (g.__perfThumbWindows = { shown: 0, focused: 0 });
      for (const w of BrowserWindow.getAllWindows()) {
        w.on('show', () => seen.shown++);
        w.on('focus', () => seen.focused++);
      }
      electron.on('browser-window-created', (_e, w) => {
        w.on('show', () => seen.shown++);
        w.on('focus', () => seen.focused++);
      });
    });
    // Not timed: Insert hidden (another sidebar view, or none), so opening it is the first time its tiles are asked for.
    const insert = win.locator('.rail button[data-rail="insert"]');
    if ((await insert.getAttribute('aria-pressed')) === 'true') await insert.click();
    // Not timed: one card painted on the brand colour, so the colour change must draw it again (the fixture's cards
    // do not use the brand colour: drawn again, the others come out the same).
    const card = Object.values(before.state.components).find((d) => d.owner === 'project' && d.name === THUMBS_BRAND_CARD);
    expect(card?.tree?.rootIds[0], `the fixture has no ${THUMBS_BRAND_CARD} to paint on the brand colour`);
    const unpainted = await win.evaluate(
      async ([id, nodeId]) => {
        const r = await (globalThis as unknown as EditorPage).builder.project.apply(
          {
            operations: [
              {
                type: 'node.setStyle',
                owner: { kind: 'component', id },
                nodeId,
                scope: 'base',
                property: 'background',
                value: { token: 'color.brand' }
              }
            ]
          },
          { label: 'Benchmark brand card' }
        );
        return r.ok ? null : (r.error?.message ?? 'no reason given');
      },
      [card.id, card.tree.rootIds[0]] as const
    );
    expect(unpainted === null, `painting ${THUMBS_BRAND_CARD} on the brand colour was refused: ${unpainted}`);
    const tiles0 = await thumbTiles(win);
    expect(
      tiles0.every((t) => t.state !== 'ready'),
      'a thumbnail was already drawn before Insert was opened'
    );
    await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
    await thumbsQuiet(ctx, 'before Insert was opened');
    // From cold: nothing asked for in this launch, and nothing in the project's thumbnail cache.
    const early = await ctx.waitTrace(() => true, 0);
    expect(!early.first('thumbs.asked'), 'a thumbnail was asked for before Insert was opened');
    const cache = join(ctx.projectDir, '.siteorigin', 'cache', 'thumbs');
    expect(
      !existsSync(cache) || !readdirSync(cache).some((n) => n.endsWith('.png')),
      'the project’s thumbnail cache is not empty before Insert was opened'
    );
    await ctx.mark('scenario.start', { scenario: 'thumbs' });

    // fill: Insert opened and every component shown, until each tile in view has its picture; then until quiet.
    const fillAt = Date.now();
    await ctx.mark('thumbs.window', { scenario: 'thumbs', point: 'fill' });
    await insert.click();
    await win.locator('#editor-sidebar button.insert-more', { hasText: `Show all ${count} components` }).click({ timeout: 15_000 });
    const filled = await thumbsShown(win, count, 'opening Insert');
    await ctx.mark('thumbs.window', { scenario: 'thumbs', point: 'filled', inView: filled.filter((t) => t.inView).length });
    await thumbsQuiet(ctx, 'opening Insert', fillAt);
    await ctx.mark('thumbs.window', { scenario: 'thumbs', point: 'fillQuiet' });
    await thumbsCurrent(win, 'opening Insert');
    await thumbsQuiet(ctx, 'after opening Insert');

    // edit: with Insert open, a change that cannot change how any component looks (the home hero's Heading).
    const heading = `${THUMBS_HEADING} ${ctx.iteration}`;
    const atEdit = await snapshotOf(win);
    expect(atEdit, 'the project closed');
    const editAt = Date.now();
    await ctx.mark('thumbs.window', { scenario: 'thumbs', point: 'edit' });
    const refused = await win.evaluate(
      async ([pageId, nodeId, value]) => {
        const r = await (globalThis as unknown as EditorPage).builder.project.apply(
          { operations: [{ type: 'instance.setProp', owner: { kind: 'page', id: pageId }, nodeId, prop: 'heading', value }] },
          { label: 'Benchmark heading' }
        );
        return r.ok ? null : (r.error?.message ?? 'no reason given');
      },
      [fixture.homePageId, fixture.heroId, heading] as const
    );
    expect(refused === null, `the heading edit was refused: ${refused}`);
    await preview(win).getByRole('heading', { name: heading, exact: true, level: 1 }).first().waitFor({ timeout: 60_000 });
    await ctx.waitTrace((t) => !!t.first('canvas.revisionApplied', atRevision(atEdit.revision + 1)), 30_000);
    await thumbsQuiet(ctx, 'the heading edit', editAt);
    await ctx.mark('thumbs.window', { scenario: 'thumbs', point: 'edited' });
    const edited = await snapshotOf(win);
    expect(
      edited && edited.revision === atEdit.revision + 1,
      `the heading edit left the project at revision ${edited?.revision}, not ${atEdit.revision + 1}`
    );
    const doc = join(ctx.projectDir, 'siteorigin', 'pages', `${fixture.homePageId}.json`);
    expect(
      findHeading(existsSync(doc) ? (JSON.parse(readFileSync(doc, 'utf8')) as unknown) : null, fixture.heroId)?.heading === heading,
      'the home page’s document on disk does not hold the new heading'
    );
    await thumbsCurrent(win, 'after the heading edit');
    await thumbsQuiet(ctx, 'after the heading edit');

    // colour: one change of the brand colour, until the thumbnails go quiet; every tile in view then shows the brand.
    const brand = edited.state.tokens.overrides[BRAND] === THUMBS_BRAND ? '#7a1f5c' : THUMBS_BRAND;
    const brandPicture = () =>
      win
        .locator(`#editor-sidebar [data-definition-id="${card.id}"] img`)
        .getAttribute('src', { timeout: 5_000 })
        .catch(() => null);
    const brandTile = (await thumbTiles(win)).find((t) => t.id === card.id);
    expect(brandTile?.inView && brandTile.shown, `${THUMBS_BRAND_CARD} is not in view with its picture before the colour change`);
    const wasPainted = await brandPicture();
    const cta = () =>
      preview(win)
        .locator('.so-btn--primary')
        .first()
        .evaluate(
          (el) =>
            (globalThis as unknown as { getComputedStyle(e: unknown): { backgroundColor: string } }).getComputedStyle(el).backgroundColor
        );
    expect((await cta()) !== rgbOf(brand), `the preview already shows ${brand} before the colour change`);
    const colourAt = Date.now();
    await ctx.mark('thumbs.window', { scenario: 'thumbs', point: 'colour' });
    const notSet = await win.evaluate(
      async ([tokenId, value]) => {
        const r = await (globalThis as unknown as EditorPage).builder.project.apply(
          { operations: [{ type: 'token.set', tokenId, value }] },
          { label: 'Benchmark brand' }
        );
        return r.ok ? null : (r.error?.message ?? 'no reason given');
      },
      [BRAND, brand] as const
    );
    expect(notSet === null, `the brand colour change was refused: ${notSet}`);
    for (let i = 0; (await cta()) !== rgbOf(brand); i++) {
      expect(i < 600, `the preview’s primary button does not show the new brand colour ${brand}`);
      await sleep(100);
    }
    // The card on the brand colour is drawn again (the window lasts until it is, then until quiet).
    for (const until = Date.now() + THUMBS_WINDOW_MS; [wasPainted, null].includes(await brandPicture());) {
      expect(
        Date.now() < until,
        `${THUMBS_BRAND_CARD}, painted on the brand colour, still shows its picture from before the colour change`
      );
      await sleep(16);
    }
    await thumbsQuiet(ctx, 'the colour change', colourAt);
    await ctx.mark('thumbs.window', { scenario: 'thumbs', point: 'coloured' });
    const coloured = await snapshotOf(win);
    expect(
      coloured && coloured.revision === edited.revision + 1 && coloured.state.tokens.overrides[BRAND] === brand,
      `the colour change left the project at revision ${coloured?.revision} with ${String(coloured?.state.tokens.overrides[BRAND])}`
    );
    await thumbsShown(win, count, 'after the colour change');
    await thumbsCurrent(win, 'after the colour change');
    await thumbsQuiet(ctx, 'after the colour change');

    // scroll: the panel scrolled until the last component's tile is at the bottom of the view, until each tile in view
    // there has its picture; then until quiet.
    const scrollAt = Date.now();
    await ctx.mark('thumbs.window', { scenario: 'thumbs', point: 'scroll' });
    await win
      .locator('#editor-sidebar [data-definition-id]')
      .last()
      .evaluate((el) => (el as unknown as { scrollIntoView(o: object): void }).scrollIntoView({ block: 'end', behavior: 'instant' }));
    const atEnd = await thumbsShown(win, count, 'scrolling Insert');
    expect(
      atEnd.some((t) => t.inView && !filled.find((f) => f.id === t.id)?.inView),
      'scrolling Insert brought no tile into view that was not in view before'
    );
    expect(atEnd[atEnd.length - 1]?.inView, 'scrolled to the last component, its tile is not in view');
    await ctx.mark('thumbs.window', { scenario: 'thumbs', point: 'scrolled', inView: atEnd.filter((t) => t.inView).length });
    await thumbsQuiet(ctx, 'scrolling Insert', scrollAt);
    await ctx.mark('thumbs.window', { scenario: 'thumbs', point: 'scrollQuiet' });
    await thumbsCurrent(win, 'after scrolling Insert');

    await sleep(ctx.settleMs);
    const windows = await app.evaluate(({ BrowserWindow }) => ({
      ...(globalThis as unknown as { __perfThumbWindows: { shown: number; focused: number } }).__perfThumbWindows,
      visible: BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length
    }));
    expect(
      !windows.shown && !windows.focused && !windows.visible,
      `a window was shown (${windows.shown}) or focused (${windows.focused}) while thumbnails were drawn, or is visible (${windows.visible})`
    );
    await ctx.mark('scenario.end', { scenario: 'thumbs' });
    await ctx.waitTrace(
      (t) => !!t.first('scenario.end', forScenario('thumbs', 'renderer')) && !!t.first('scenario.end', forScenario('thumbs', 'main'))
    );
  },
  measure(trace) {
    const m = new Collector();
    for (const w of THUMB_WINDOWS) {
      const name = (metric: string) => `thumbs.${w.name}.${metric}`;
      const start = m.need(`thumbs.window ${w.start} (main)`, trace.first('thumbs.window', atThumbs(w.start, 'main')));
      const end = m.need(`thumbs.window ${w.end} (main)`, trace.first('thumbs.window', atThumbs(w.end, 'main')));
      if (w.shown) {
        const from = m.need(`thumbs.window ${w.start}`, trace.first('thumbs.window', atThumbs(w.start)));
        const shown = m.need(`thumbs.window ${w.shown}`, trace.first('thumbs.window', atThumbs(w.shown)));
        // To every tile in view showing its picture.
        m.since(name('ms'), from, shown);
        if (typeof shown?.attrs?.inView === 'number') m.count(name('inView'), shown.attrs.inView);
      }
      if (!start || !end) continue;
      const asked = trace.all('thumbs.asked', inProc('main'), start.t, end.t);
      const answered = trace.all('thumbs.answered', inProc('main'), start.t, end.t);
      const shots = trace.all('thumbs.capture', inProc('main'), start.t, end.t);
      const gained = (c: string) => counter(end, c) - counter(start, c);
      // Insert filled from cold asks for pictures and photographs them: a build that reports none did not mark them.
      if (w.name === 'fill' && (!asked.length || !gained('thumbs.captures')))
        m.need('thumbs.asked and thumbs.captures (none while Insert filled from cold)', undefined);
      m.count(name('requests'), asked.length);
      m.count(name('components'), new Set(asked.map((r) => r.attrs?.definitionId)).size);
      m.count(name('bytes'), gained('thumbs.bytes'), 'bytes');
      m.count(name('pictures'), answered.filter((r) => r.attrs?.picture === true).length);
      m.count(name('captures'), gained('thumbs.captures'));
      m.ms(
        name('captureMs'),
        shots.reduce((n, r) => n + (r.ms ?? NaN), 0)
      );
      m.count(name('keys'), gained('thumbs.keys'));
      m.count(name('brands'), gained('thumbs.brands'));
      m.ms(name('keyMs'), gained('thumbs.keyMs'));
      // Each photograph's preview: made (synchronously, on main) and written, and what it came to.
      const prepares = trace.all('thumbs.prepare', inProc('main'), start.t, end.t);
      const generated = trace.all('componentPreview.generate', inProc('main'), start.t, end.t);
      // A photograph is of a preview made for it: a build that marks photographs but none of that did not mark it.
      if (gained('thumbs.captures') > 0 && (!prepares.length || !generated.length))
        m.need(`thumbs.prepare and componentPreview.generate (none in ${w.name}, which took photographs)`, undefined);
      m.ms(
        name('prepareMs'),
        prepares.reduce((n, r) => n + (r.ms ?? NaN), 0)
      );
      m.ms(
        name('generateMs'),
        generated.reduce((n, r) => n + (r.ms ?? NaN), 0)
      );
      m.count(name('previewFiles'), gained('componentPreview.files'));
      m.count(name('previewBytes'), gained('componentPreview.bytes'), 'bytes');
      // How long the thumbnails kept the main process working after the window began: to the last of them.
      const last = Math.max(start.t, ...[...asked, ...answered, ...shots].map((r) => r.t));
      m.ms(name('busyMs'), last - start.t);
      m.ms(name('mainStallMax'), stallMax(trace, start, end));
    }
    return m;
  }
};

// ---------------------------------------------------------------------------
// previewImages
// ---------------------------------------------------------------------------

/** The page `previewImages` makes: a section for each gallery photo, holding that photo's project component. */
export const GALLERY_PAGE = { pageId: 'pg_perfgallery', title: 'Gallery', route: '/gallery/' } as const;
/** The readings `previewImages` takes, in order, and their kinds. */
export const PREVIEW_IMAGE_READINGS = [
  ['gallery', 'rest'],
  ['chat', 'peak'],
  ['chatted', 'rest'],
  ['layout', 'peak'],
  ['laidOut', 'rest'],
  ['component', 'peak'],
  ['inspected', 'rest'],
  ['insertShown', 'rest'],
  ['hover', 'peak'],
  ['hovered', 'rest'],
  ['insert', 'peak'],
  ['peeked', 'rest']
] as const;
/** Each frame window's control: the same kind of work in the editor with no frame of the preview's, so a peak's
 *  difference from its control is what the frames cost (the GPU process grows whenever the editor draws after a rest). */
export const PREVIEW_IMAGE_CONTROLS = [
  ['layout', 'chat'],
  ['component', 'chat'],
  ['insert', 'hover']
] as const;
/** How many of the theme's section tiles the `hover` control points at, each this long: the walk's pace, with no live preview. */
export const HOVER_TILES = 10;
const HOVER_MS = 600;
/** The windows whose frames' pictures `previewImages` adds up, each the stretch of the peak of that name. */
export const PREVIEW_IMAGE_WINDOWS = ['layout', 'component', 'insert'] as const;
const GALLERY_ADDED_AT = '2026-01-03T00:00:00.000Z';
const two = (i: number) => String(i).padStart(2, '0');

/** A gallery photo's library record, as an import of it records it (with its copies), from the bytes of its file. */
export function galleryRecord(p: GalleryPhoto, i: number, bytes: Buffer): Record<string, unknown> {
  return {
    id: `img-gallery-${two(i)}`,
    name: p.name,
    file: p.file,
    mime: 'image/jpeg',
    bytes: bytes.length,
    width: p.width,
    height: p.height,
    hash: createHash('sha256').update(bytes).digest('hex'),
    kind: 'image',
    variants: p.variants,
    createdAt: GALLERY_ADDED_AT
  };
}

/** Gallery photo `i`'s component's ID: the same in every launch, so what a check reports of it is too. */
export const galleryDefinitionId = (i: number) => `proj.gallery-photo-${two(i)}-bench`;

/** A project component showing gallery photo `i` (from 1), as the fixture's cards are made: a heading, a line, the photo. */
export function galleryComponent(i: number): Record<string, unknown> {
  return {
    type: 'component.upsert',
    newDefinitionId: galleryDefinitionId(i),
    name: `Gallery photo ${two(i)}`,
    properties: {},
    nodes: [
      { kind: 'element', id: 'root', tag: 'article', children: ['title', 'body', 'pic'] },
      { kind: 'text', id: 'title', tag: 'h3', text: `Photo ${two(i)}` },
      { kind: 'text', id: 'body', tag: 'p', text: `Gallery photo ${two(i)}, as the benchmark shows it.` },
      { kind: 'image', id: 'pic', image: { assetId: `img-gallery-${two(i)}`, alt: `Gallery photo ${two(i)}` } }
    ]
  };
}

/** The gallery page, and on it a section holding each of `definitions` in turn. */
export function galleryPlacements(definitions: string[]): Array<Record<string, unknown>> {
  const owner = { kind: 'page', id: GALLERY_PAGE.pageId };
  return [
    { type: 'page.create', pageId: GALLERY_PAGE.pageId, title: GALLERY_PAGE.title, route: GALLERY_PAGE.route },
    ...definitions.flatMap((definitionId, n) => [
      { type: 'node.insert', owner, parentId: null, componentId: 'layout.section', newNodeId: `n_gals${two(n + 1)}` },
      { type: 'node.insert', owner, parentId: `n_gals${two(n + 1)}`, slot: 'content', definitionId, newNodeId: `n_galc${two(n + 1)}` }
    ])
  ];
}

/** The canvas reporting a page of the site ready to edit (not a component preview, nor Preview mode). */
const canvasPageReady = (r: PerfRecord): boolean => r.proc === 'renderer' && r.attrs?.mode === 'edit' && r.attrs?.studio === false;

const atPreviewImages = (window: string, edge: 'start' | 'end') => (r: PerfRecord) =>
  r.proc === 'renderer' && r.attrs?.scenario === 'previewImages' && r.attrs?.window === window && r.attrs?.edge === edge;

/** The gallery's pictures the canvas's page has, by the address each was given, and those loaded. */
async function galleryShown(win: Page): Promise<{ images: number; loaded: number }> {
  return preview(win)
    .locator('img')
    .evaluateAll((els) => {
      const mine = els.filter((e) =>
        ((e as unknown as { getAttribute(n: string): string | null }).getAttribute('src') ?? '').includes('/assets/gallery-')
      );
      return {
        images: mine.length,
        loaded: mine.filter(
          (e) =>
            (e as unknown as { complete: boolean; naturalWidth: number }).complete &&
            (e as unknown as { naturalWidth: number }).naturalWidth > 0
        ).length
      };
    });
}

/** The pointer onto `tile`, once it is scrolled into view and the scroll has settled (two frames, and where it is holds still). */
async function pointAt(win: Page, tile: ReturnType<Page['locator']>) {
  await tile.scrollIntoViewIfNeeded();
  let box = await tile.boundingBox();
  for (let n = 0; n < 20; n++) {
    await win.evaluate(
      () =>
        new Promise<void>((done) =>
          (globalThis as unknown as { requestAnimationFrame(f: () => void): void }).requestAnimationFrame(() =>
            (globalThis as unknown as { requestAnimationFrame(f: () => void): void }).requestAnimationFrame(() => done())
          )
        )
    );
    const again = await tile.boundingBox();
    if (box && again && box.y === again.y && box.x === again.x) break;
    box = again;
  }
  await tile.hover();
}

/** How far the canvas's page is scrolled: a window that scrolled it drew more of the gallery there than at rest. */
const canvasScroll = (win: Page): Promise<number> =>
  preview(win)
    .locator('html')
    .evaluate(() => Math.round((globalThis as unknown as { scrollY: number }).scrollY));

/** The last result the model was given for a call of `tool`, as the scripted server received it (its text, and as read). */
function toolResult(server: MockOpenAIServer, tool: string): { text: string; value: unknown } | undefined {
  for (const q of [...server.requests].reverse()) {
    const messages = (q.body as { messages?: Array<{ role?: string; name?: string; content?: unknown }> }).messages ?? [];
    const m = messages.filter((x) => x.role === 'tool' && x.name === tool).at(-1);
    if (!m) continue;
    const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content);
    try {
      return { text, value: JSON.parse(text) };
    } catch {
      return { text, value: text };
    }
  }
  return undefined;
}

/** A number standing for a text, so two runs can tell whether a check reported the same (its first 48 bits of SHA-256). */
export const digestOf = (text: string): number => parseInt(createHash('sha256').update(text).digest('hex').slice(0, 12), 16);

/** The widths inspect_component measures a component at (src/agent/component-inspection.ts INSPECT_WIDTHS). */
const COMPONENT_WIDTHS = [390, 1280];

/**
 * Each frame's pictures in a window, or null when a frame did not say: every page check's load (inspect.done), every
 * component measurement (componentPreview.measured, at both widths), or each of the 20 live previews as its last
 * measurement found it (livePreview.measured, by session). `measured` counts the measurements (a component check
 * measures both widths in one frame); `pictures` and `pixels` add up what each held.
 */
export function windowPictures(
  trace: Trace,
  window: (typeof PREVIEW_IMAGE_WINDOWS)[number],
  from: number,
  to: number
): { measured: number; pictures: number; pixels: number } | null {
  const marks =
    window === 'layout'
      ? trace.all('inspect.done', inProc('main'), from, to)
      : window === 'component'
        ? trace.all('componentPreview.measured', inProc('main'), from, to)
        : trace.all('livePreview.measured', inProc('renderer'), from, to);
  if (window === 'insert' && marks.some((r) => typeof r.attrs?.session !== 'string')) return null;
  const counted = window === 'insert' ? [...new Map(marks.map((r) => [r.attrs!.session as string, r])).values()] : marks;
  if (!counted.length || counted.some((r) => typeof r.attrs?.pictures !== 'number' || typeof r.attrs?.pixels !== 'number')) return null;
  if (window === 'insert' && counted.length !== GALLERY_COUNT) return null;
  if (window === 'component' && !COMPONENT_WIDTHS.every((w) => counted.some((r) => r.attrs?.width === w))) return null;
  return {
    measured: counted.length,
    pictures: counted.reduce((n, r) => n + (r.attrs!.pictures as number), 0),
    pixels: counted.reduce((n, r) => n + (r.attrs!.pixels as number), 0)
  };
}

export const previewImages: Scenario = {
  name: 'previewImages',
  after: 'open',
  memory: true,
  deadlineMs: 15 * 60_000,
  description: `The memory of the app's processes, the preview's renderer above all, with a page of ${GALLERY_COUNT} photographs on the canvas: at rest, at its peak in a turn of the assistant (a scripted model) that only answers, at rest, at its peak while it checks that page's layout, at rest, at its peak while it checks one of its photo components, at rest, with Insert open on Your components, at its peak while the pointer rests on the theme's section tiles in turn, at rest, at its peak while the live previews of all ${GALLERY_COUNT} photo components are shown there one after another, and at rest once they are gone; with the pictures each of those frames chose.`,
  async run(ctx) {
    const { win } = ctx;
    const probe = ctx.memory;
    if (!probe) throw new Error('previewImages was run without a memory probe');
    const before = await snapshotOf(win);
    expect(before, 'no project is open');
    // Not measured: the gallery's photos written where an import stores them, added to the library as an import adds
    // them, each shown by a project component of its own, and those placed on a new page, a section each.
    const gallery = await galleryPhotos();
    const records = gallery.photos.map((p, n) => {
      for (const f of [p.file, ...p.variants.map((v) => v.file)]) {
        mkdirSync(dirname(join(ctx.projectDir, f)), { recursive: true });
        copyFileSync(join(gallery.dir, basename(f)), join(ctx.projectDir, f));
      }
      return galleryRecord(p, n + 1, readFileSync(join(gallery.dir, basename(p.file))));
    });
    const apply = (operations: Array<Record<string, unknown>>, label: string) =>
      win.evaluate(
        async (a) => {
          const r = await (globalThis as unknown as EditorPage).builder.project.apply({ operations: a.operations } as never, {
            label: a.label
          });
          return r.ok
            ? { revision: r.revision, results: (r.results ?? []).map((x) => (typeof x.definitionId === 'string' ? x.definitionId : null)) }
            : { error: r.error?.message ?? 'no reason given' };
        },
        { operations, label }
      );
    const made = await apply(
      [...records.map((asset) => ({ type: 'asset.add', asset })), ...gallery.photos.map((_, n) => galleryComponent(n + 1))],
      'Benchmark gallery photos'
    );
    expect(!('error' in made), `adding the gallery's photos and components was refused: ${'error' in made ? made.error : ''}`);
    const definitions = made.results.slice(records.length);
    expect(
      definitions.length === GALLERY_COUNT && definitions.every((d, n) => d === galleryDefinitionId(n + 1)),
      'the gallery’s components were not all made'
    );
    const placed = await apply(galleryPlacements(definitions as string[]), 'Benchmark gallery page');
    expect(!('error' in placed), `making the gallery page was refused: ${'error' in placed ? placed.error : ''}`);
    await ctx.waitTrace((t) => !!t.first('renderer.commit', atRevision(placed.revision)), 30_000);
    const server = await new MockOpenAIServer().start();
    try {
      // The scripted model in native tool mode, as `ai` sets it, and the window reloaded to take it.
      await win.evaluate(
        (url) =>
          (globalThis as unknown as EditorPage).builder.app.setSettings({
            ai: {
              provider: 'local',
              models: { local: 'test-model' },
              local: { baseURL: url, allowRemote: false, toolMode: 'native', contextWindow: 131_072 }
            }
          } as never),
        server.baseURL
      );
      await ctx.mark('previewImages.open', { scenario: 'previewImages' });
      const opened = (await ctx.waitTrace((t) => !!t.first('previewImages.open', inProc('main')), 15_000)).first(
        'previewImages.open',
        inProc('main')
      );
      await win.reload();
      await win.locator('.editor').waitFor({ timeout: 60_000 });
      await preview(win).locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 60_000 });
      // The gallery on the canvas (the page just made is the one the editor opens on), opened from Pages if it is not,
      // until the canvas says it is ready and its first photo shows.
      await showSidebar(win, 'Pages');
      const row = win.locator(`.side-panel-view:not([hidden]) [data-page="${GALLERY_PAGE.pageId}"]`).first();
      if ((await row.getAttribute('aria-selected')) !== 'true') await row.click();
      // The canvas's page ready after the reload, then on the gallery (a page opened in the canvas is navigated to in
      // the same page, which says so as `navigated`, not `ready`).
      const ready = await ctx.waitTrace((t) => !!t.first('canvas.ready', canvasPageReady, opened?.t ?? Infinity), 60_000);
      expect(
        ready.first('canvas.ready', canvasPageReady, opened?.t ?? Infinity),
        'the canvas never reported a page ready after the reload'
      );
      await preview(win).getByRole('heading', { name: 'Photo 01', exact: true }).first().waitFor({ timeout: 30_000 });
      const at = await preview(win)
        .locator('html')
        .evaluate(() => (globalThis as unknown as { location: { pathname: string } }).location.pathname);
      expect(at === GALLERY_PAGE.route, `the canvas shows ${at}, not the gallery page`);
      const deadline = Date.now() + 30_000;
      let shown = await galleryShown(win);
      while ((shown.images !== GALLERY_COUNT || shown.loaded < 1) && Date.now() < deadline) {
        await sleep(200);
        shown = await galleryShown(win);
      }
      expect(shown.images === GALLERY_COUNT, `the canvas shows ${shown.images} of the gallery’s ${GALLERY_COUNT} photos`);
      expect(shown.loaded >= 1, 'the canvas shows none of the gallery’s photos loaded');
      // The AI panel in Edit mode with Whole site chosen, as `ai` asks: page checks measure the live preview only there.
      await showAi(win);
      await composer(win).waitFor({ timeout: 15_000 });
      const ask = win.getByRole('button', { name: /^What your next message does: Ask/ });
      if (await ask.count()) {
        await ask.first().click();
        await win.getByRole('menuitemradio', { name: /^Edit/ }).click();
      }
      await win
        .getByRole('button', { name: /^What the AI may change:/ })
        .first()
        .click();
      await win
        .getByRole('menuitemradio', { name: /^Whole site/ })
        .or(win.getByRole('menuitem', { name: /^Whole site/ }))
        .first()
        .click();
      await expectChip(win);
      await sleep(WORKSPACE_SAVE_WAIT_MS);
      await ctx.mark('scenario.start', { scenario: 'previewImages' });
      await probe.rest('gallery');

      /** One request of the scripted model, which asks for `call` and then answers, its peak read as `label`. */
      const chatDir = join(ctx.projectDir, '.siteorigin', 'sessions', 'chat');
      const request = async (label: 'layout' | 'component', text: string, call: { id: string; name: string; args: unknown }) => {
        const asked = server.requests.filter((q) => q.method === 'POST').length;
        server.script(toolCallsReply([call]), textReply(`Checked: ${label}.`));
        server.respond = () => textReply('Done.');
        await composer(win).fill(text);
        await sleep(WORKSPACE_SAVE_WAIT_MS);
        await ctx.mark('previewImages.window', { scenario: 'previewImages', window: label, edge: 'start' });
        await probe.peak(label, async () => {
          await win.keyboard.press('Enter');
          await win.waitForFunction(() => !!(globalThis as unknown as DomPage).document.querySelector('.run-strip'), undefined, {
            timeout: 30_000
          });
          await win.waitForFunction(() => !(globalThis as unknown as DomPage).document.querySelector('.run-strip'), undefined, {
            timeout: AI_RUN_MS,
            polling: 100
          });
        });
        await ctx.mark('previewImages.window', { scenario: 'previewImages', window: label, edge: 'end', canvasY: await canvasScroll(win) });
        const end = Date.now() + 15_000;
        let result = savedRun(chatDir, text)?.result;
        while (!result && Date.now() < end) {
          await sleep(100);
          result = savedRun(chatDir, text)?.result;
        }
        expect(result, `the ${label} check's result was not saved with its conversation`);
        // A check that changes nothing ends with nothing changed, as a person sees it in the log.
        expect(result.status === 'no-changes', `the ${label} check ended ${result.status}: ${result.summary}`);
        const posts = server.requests.filter((q) => q.method === 'POST').length - asked;
        expect(posts === 2, `the ${label} check asked the model ${posts} times, not 2`);
        const answer = toolResult(server, call.name);
        expect(answer && answer.value && typeof answer.value === 'object', `the model was given no result for the ${label} check`);
        return { value: answer.value as Record<string, unknown>, text: answer.text };
      };

      // The control for both checks: a turn of the scripted model that answers in words, measuring nothing.
      const said = 'Say hello.';
      const askedBefore = server.requests.filter((q) => q.method === 'POST').length;
      server.script(textReply('Hello.'));
      server.respond = () => textReply('Done.');
      await composer(win).fill(said);
      await sleep(WORKSPACE_SAVE_WAIT_MS);
      await probe.peak('chat', async () => {
        await win.keyboard.press('Enter');
        await win.waitForFunction(() => !!(globalThis as unknown as DomPage).document.querySelector('.run-strip'), undefined, {
          timeout: 30_000
        });
        await win.waitForFunction(() => !(globalThis as unknown as DomPage).document.querySelector('.run-strip'), undefined, {
          timeout: AI_RUN_MS,
          polling: 100
        });
      });
      const answered = server.requests.filter((q) => q.method === 'POST').length - askedBefore;
      expect(answered === 1, `the control turn asked the model ${answered} times, not once`);
      await probe.rest('chatted');

      // The layout of the gallery page at desktop width: every photo on it loaded, none failed.
      const layout = await request('layout', `Check how the ${GALLERY_PAGE.title} page lays out at desktop width.`, {
        id: 'call_layout',
        name: 'inspect_layout',
        args: { pageId: GALLERY_PAGE.pageId, viewport: 'desktop' }
      });
      const report = layout.value.report as
        | { error?: unknown; path?: unknown; documentHeight?: unknown; images?: { total?: unknown; loaded?: unknown; failed?: unknown } }
        | undefined;
      expect(
        layout.value.ok === true && report && !report.error,
        `the layout check could not run: ${String(report?.error ?? layout.value.error)}`
      );
      expect(report.path === GALLERY_PAGE.route, `the layout check measured ${String(report.path)}, not the gallery page`);
      expect(
        report.images?.total === GALLERY_COUNT && report.images.loaded === GALLERY_COUNT && report.images.failed === 0,
        `the layout check found ${String(report.images?.loaded)} of ${String(report.images?.total)} images loaded and ${String(report.images?.failed)} failed, not all ${GALLERY_COUNT} loaded`
      );
      // What the check reported, as a number per report: the same page measured the same way reports the same.
      await ctx.mark('previewImages.checked', {
        scenario: 'previewImages',
        window: 'layout',
        digest: digestOf(JSON.stringify(report)),
        height: typeof report.documentHeight === 'number' ? report.documentHeight : -1
      });
      // At rest between the two checks, so each peak starts from where the app rests (the GPU process lets go of a
      // frame's pictures some seconds after the frame goes).
      await probe.rest('laidOut');
      // The first photo component, in every case inspect_component measures.
      const component = await request('component', 'Check the Gallery photo 01 component on phones and desktops.', {
        id: 'call_component',
        name: 'inspect_component',
        args: { definitionId: definitions[0] }
      });
      expect(
        component.value.ok !== false && !component.value.error,
        `the component check could not run: ${String(component.value.error ?? component.text.slice(0, 300))}`
      );
      // Of the first photo's component, whole: every case measured in this call, none failed, nothing left unchecked.
      const cases = component.value.cases;
      expect(
        component.value.definitionId === definitions[0],
        `the component check measured ${String(component.value.definitionId)}, not ${definitions[0]}`
      );
      expect(
        Array.isArray(cases) && cases.length > 0 && !component.value.incomplete && !component.value.failed && !component.value.next,
        `the component check was not whole: ${component.text.slice(0, 300)}`
      );
      await ctx.mark('previewImages.checked', {
        scenario: 'previewImages',
        window: 'component',
        digest: digestOf(component.text),
        height: -1
      });
      await probe.rest('inspected');

      // Insert opened on Your components, all shown, and left until their thumbnails are drawn (not measured). The
      // pointer is kept off the panel meanwhile, so no tile scrolled under it opens a preview before the readings.
      const yours = ctx.fixture.projectComponents + GALLERY_COUNT;
      await win.mouse.move(2, 2);
      const insert = win.locator('.rail button[data-rail="insert"]');
      if ((await insert.getAttribute('aria-pressed')) !== 'true') await insert.click();
      const more = win.locator('#editor-sidebar button.insert-more', { hasText: `Show all ${yours} components` });
      if (await more.count()) await more.first().click({ timeout: 15_000 });
      // A click leaves the pointer where it pressed: off the panel again before the tiles move under it.
      await win.mouse.move(2, 2);
      await win.locator('.insert-peek').waitFor({ state: 'detached', timeout: 15_000 });
      await thumbsShown(win, yours, 'opening Insert');
      // Every tile's thumbnail drawn before the walk (each tile scrolled into view in turn, then the first gallery photo's
      // again), so the walk's peak is the live previews' alone: a tile scrolled into view would have its thumbnail drawn.
      for (const id of [...(await thumbTiles(win)).map((t) => t.id), definitions[0]]) {
        await win.locator(`#editor-sidebar [data-definition-id="${id}"]`).first().scrollIntoViewIfNeeded();
        await thumbsShown(win, yours, 'scrolling Insert through its tiles');
      }
      await thumbsQuiet(ctx, 'opening Insert');
      const drawn = (await thumbTiles(win)).filter((t) => t.state === 'ready').length;
      expect(drawn === yours, `${drawn} of the ${yours} thumbnails were drawn before the walk`);
      expect(!(await win.locator('.insert-peek').count()), 'a larger preview was open before the walk');
      await probe.rest('insertShown');
      // The control for the walk: the pointer resting on the theme's section tiles in turn, at the walk's pace, each
      // opening its larger preview, a sketch with no live frame.
      const sections = win.locator('#editor-sidebar .insert-tile.section');
      expect((await sections.count()) >= HOVER_TILES, `Insert lists ${await sections.count()} section tiles, not ${HOVER_TILES}`);
      let sketched = 0;
      await probe.peak('hover', async () => {
        for (let k = 0; k < HOVER_TILES; k++) {
          await pointAt(win, sections.nth(k));
          await sleep(HOVER_MS);
          if ((await win.locator('.insert-peek:not(.lib)').count()) && !(await win.locator('.insert-live iframe').count())) sketched++;
        }
      });
      expect(sketched >= HOVER_TILES - 1, `the section tiles opened ${sketched} of ${HOVER_TILES} larger previews`);
      expect(!(await win.locator('.insert-live iframe').count()), 'a section tile’s preview held a live frame');
      await win.mouse.move(2, 2);
      await win.locator('.insert-peek').waitFor({ state: 'detached', timeout: 15_000 });
      await win.locator(`#editor-sidebar [data-definition-id="${definitions[0]}"]`).first().scrollIntoViewIfNeeded();
      await probe.rest('hovered');
      // Each photo component's live preview, one after another, as the pointer moves down Your components: each until
      // the larger preview beside the panel shows the component rendered live.
      await ctx.mark('previewImages.window', { scenario: 'previewImages', window: 'insert', edge: 'start' });
      let retried = 0;
      await probe.peak('insert', async () => {
        for (let i = 1; i <= GALLERY_COUNT; i++) {
          const tile = win.locator(`#editor-sidebar [data-definition-id="${definitions[i - 1]}"]`).first();
          const peek = win.locator('.insert-peek.lib', { hasText: `Gallery photo ${two(i)}` });
          await pointAt(win, tile);
          // A scroll Insert takes after the pointer came onto the tile closes the preview it opened (onBodyScroll): the
          // pointer leaves and comes back once, as a person's would.
          if (
            !(await peek.waitFor({ timeout: 5_000 }).then(
              () => true,
              () => false
            ))
          ) {
            await win.mouse.move(2, 2);
            await win.locator('.insert-peek').waitFor({ state: 'detached', timeout: 15_000 });
            await pointAt(win, tile);
          }
          // A live preview whose page never says it is ready (the app's, about one in 150 on a busy Mac) is shown again
          // once, the pointer leaving and coming back: counted, so a build that needs it more shows it.
          const live = peek.locator('.insert-live[data-preview-state="ready"]');
          if (
            !(await live.waitFor({ timeout: 25_000 }).then(
              () => true,
              () => false
            ))
          ) {
            retried++;
            await win.mouse.move(2, 2);
            await win.locator('.insert-peek').waitFor({ state: 'detached', timeout: 15_000 });
            await pointAt(win, tile);
            await live.waitFor({ timeout: 30_000 });
          }
          // The live preview shows this photo's component, its photo loaded.
          const shows = await peek
            .frameLocator('iframe')
            .locator(`img[src*="/gallery-${two(i)}-"]`)
            .first()
            .evaluate(
              (img) =>
                (img as unknown as { complete: boolean; naturalWidth: number }).complete &&
                (img as unknown as { naturalWidth: number }).naturalWidth > 0,
              undefined,
              { timeout: 5_000 }
            )
            .catch(() => false);
          expect(shows, `the live preview of Gallery photo ${two(i)} does not show its photo`);
        }
      });
      await ctx.mark('previewImages.window', {
        scenario: 'previewImages',
        window: 'insert',
        edge: 'end',
        canvasY: await canvasScroll(win),
        retried
      });
      const walked = await ctx.waitTrace(
        (t) => !!t.first('previewImages.window', (r) => r.proc === 'main' && r.attrs?.window === 'insert' && r.attrs?.edge === 'end'),
        15_000
      );
      const walkStart = walked.first(
        'previewImages.window',
        (r) => r.proc === 'main' && r.attrs?.window === 'insert' && r.attrs?.edge === 'start'
      );
      const walkEnd = walked.first(
        'previewImages.window',
        (r) => r.proc === 'main' && r.attrs?.window === 'insert' && r.attrs?.edge === 'end'
      );
      const redrawn = walked.all('thumbs.asked', inProc('main'), walkStart?.t ?? 0, walkEnd?.t ?? Infinity).length;
      expect(walkStart && walkEnd && !redrawn, `the walk through the live previews asked for ${redrawn} thumbnails`);
      // The pointer off the panel, the last preview gone, then at rest once nothing of the previews is left.
      await win.mouse.move(2, 2);
      await win.locator('.insert-peek').waitFor({ state: 'detached', timeout: 15_000 });
      expect(!(await win.locator('.insert-live iframe').count()), 'a live preview frame is still in the editor after its preview closed');
      await probe.rest('peeked');
      // Nothing changed the project: every check measured, no check edited.
      const after = await snapshotOf(win);
      expect(
        after && after.revision === placed.revision,
        `the checks left the project at revision ${after?.revision}, not ${placed.revision}`
      );
      await ctx.mark('scenario.end', { scenario: 'previewImages' });
      await ctx.waitTrace((t) => !!t.first('scenario.end', forScenario('previewImages', 'renderer')));
    } finally {
      await server.stop();
    }
  },
  measure(trace, _fixture, readings = []) {
    const m = new Collector();
    const reading = (label: string, kind: 'rest' | 'peak' = 'rest') => readings.find((r) => r.label === label && r.kind === kind);
    for (const [label, kind] of PREVIEW_IMAGE_READINGS) readingMetrics(m, label, reading(label, kind));
    growthMetrics(m, 'inspect', reading('gallery'), reading('inspected'));
    growthMetrics(m, 'previews', reading('hovered'), reading('peeked'));
    // What each window's frames cost over its control's peak: `memory.layoutOverChat.growth.*` and so on.
    for (const [w, control] of PREVIEW_IMAGE_CONTROLS)
      growthMetrics(m, `${w}Over${control[0].toUpperCase()}${control.slice(1)}`, reading(control, 'peak'), reading(w, 'peak'));
    for (const w of PREVIEW_IMAGE_WINDOWS) {
      const start = m.need(`previewImages.window ${w} start`, trace.first('previewImages.window', atPreviewImages(w, 'start')));
      const end = m.need(`previewImages.window ${w} end`, trace.first('previewImages.window', atPreviewImages(w, 'end')));
      if (!start || !end) continue;
      const held = windowPictures(trace, w, start.t, end.t);
      if (!held) {
        m.need(`the pictures of the ${w} window's frames`, undefined);
        continue;
      }
      m.count(`canvas.${w}.scrollY`, typeof end.attrs?.canvasY === 'number' ? end.attrs.canvasY : -1);
      if (w === 'insert') m.count('insert.retried', typeof end.attrs?.retried === 'number' ? end.attrs.retried : -1);
      m.count(`pictures.${w}.measured`, held.measured);
      m.count(`pictures.${w}.pictures`, held.pictures);
      // Decoded as the browser holds a picture: four bytes a pixel.
      m.count(`pictures.${w}.bytes`, held.pixels * 4, 'bytes');
    }
    // The assistant's two checks reported what they did before: their reports' digests, and the page's height.
    for (const w of ['layout', 'component'] as const) {
      const checked = m.need(
        `previewImages.checked ${w}`,
        trace.first('previewImages.checked', (r) => r.proc === 'renderer' && r.attrs?.window === w)
      );
      if (!checked) continue;
      m.count(`checks.${w}.digest`, checked.attrs!.digest as number);
      if (w === 'layout') m.count('checks.layout.documentHeight', checked.attrs!.height as number);
    }
    return m;
  }
};

// ---------------------------------------------------------------------------
// postsImport
// ---------------------------------------------------------------------------

/** The readings `postsImport` takes, in order, and their kinds. */
export const POSTS_IMPORT_READINGS = [
  ['canvas', 'rest'],
  ['read', 'peak'],
  ['review', 'rest'],
  ['cancelled', 'rest'],
  ['commit', 'peak'],
  ['imported', 'rest']
] as const;
/** How long the review of the export may take to open, and its import to finish. */
const POSTS_REVIEW_MS = 120_000;
const POSTS_COMMIT_MS = 300_000;

/** Choose Import… and the file option in the Posts panel, with the chooser answered by `file`. */
async function choosePostsImport(ctx: ScenarioContext, file: string): Promise<void> {
  const { win, app } = ctx;
  const answer: DesktopCall = { op: 'setAnswers', answers: [{ dialog: 'open', paths: [file] }], request: null };
  const set = (await app.evaluate(desktopInMain, answer)) as { error?: string };
  if (set.error) throw new Error(`The file chooser could not be answered: ${set.error}`);
  const panel = win.locator('.posts-panel');
  // The head's Import… while there is no collection yet; the collection's options menu once there is.
  const head = panel.getByTestId('posts-import');
  if (await head.isVisible()) await head.click();
  else {
    await panel
      .getByRole('button', { name: / options$/ })
      .first()
      .click();
    await win.getByRole('menuitem', { name: /^Import…/ }).click();
  }
  await win.getByRole('dialog', { name: 'Import', exact: true }).getByRole('button', { name: 'Choose a file…', exact: true }).click();
}

/** Facts shown up front in the review, and the source under Import details. */
export function checkImportSummary(summary: string, details: string, created: boolean): void {
  const facts = [
    new RegExp(`Posts\\s+${(WP_POSTS - WP_DRAFTS).toLocaleString('en-US')} published and ${WP_DRAFTS} drafts`),
    new RegExp(`Pictures\\s+${WP_PICTURES} found`),
    created ? /Into\s+Posts, a new collection at \/blog\// : /Into\s+Posts at \/blog\//,
    new RegExp(`Pages\\s+${WP_PAGES} published`),
    new RegExp(
      `Old addresses\\s+${(WP_POSTS - WP_DRAFTS + WP_PAGES + WP_AUTHORS.length).toLocaleString('en-US')} keep working, ${WP_DRAFTS} once their posts are published, ${WP_UNVERIFIED.length} unverified`
    ),
    new RegExp(`${WP_MENU_ITEMS} menu items: they are in no menu the import can bring\\.`)
  ];
  for (const fact of facts)
    expect(fact.test(summary), `the review does not say ${fact.source}: ${summary.replace(/\s+/g, ' ').slice(0, 400)}`);
  expect(!summary.includes('missing'), 'the review says pictures are missing');
  expect(/From\s+export\.xml \(https:\/\/harbour-notes\.example\)/.test(details), 'Import details do not name the export and its site');
}

/**
 * Every old address survives, including a draft's rule that takes effect only when published. Catch a wrong target
 * even when the count of rules is right. This runs after the timed import.
 */
export function checkImportAddresses(
  entries: readonly Pick<EntryDoc, 'id' | 'draft' | 'slug'>[],
  redirects: readonly SiteRedirect[]
): void {
  const byPath = new Map(redirects.map((r) => [r.from, r]));
  const bySlug = new Map(entries.map((e) => [e.slug, e]));
  const archives = [...WP_AUTHORS, ...WP_UNVERIFIED];
  expect(
    byPath.size === redirects.length && byPath.size === WP_POSTS + archives.length + 1,
    'the old post, archive and feed addresses were not each kept once'
  );
  for (let i = 1; i <= WP_POSTS; i++) {
    const post = wpPost(i);
    const entry = bySlug.get(post.slug);
    expect(
      entry && !!entry.draft === post.draft && byPath.get(post.path)?.entryId === entry.id,
      `the old address ${post.path} does not lead to its post with the expected publication status`
    );
  }
  for (const from of archives) {
    const rule = byPath.get(from);
    expect(rule?.archiveOf === 'posts' && rule.to === `/blog${from}`, `the old address ${from} does not lead to its archive`);
  }
  expect(byPath.get('/feed/')?.to === '/rss.xml', 'the old feed address does not lead to the feed');
}

/** The review of the export, open and saying what it would bring; the digest of what it shows. */
async function checkPostsReview(ctx: ScenarioContext, created: boolean): Promise<number> {
  const modal = ctx.win.locator('.modal');
  // The export's pages come with its posts (#1847), each at its own old address.
  await modal
    .getByRole('heading', { name: `Import ${WP_POSTS.toLocaleString('en-US')} posts and ${WP_PAGES} pages`, exact: true })
    .waitFor({ timeout: POSTS_REVIEW_MS });
  const summary = await modal.locator('.import-summary').first().innerText();
  const details = modal.getByTestId('post-import-details');
  await details.locator('summary').click();
  checkImportSummary(summary, await details.innerText(), created);
  expect(!(await modal.getByTestId('post-import-problems').count()), 'the review says the posts can’t be imported');
  return digestOf(await modal.innerText());
}

/**
 * The posts an import added, as a number: every new entry of the Posts collection with what it holds, its links to
 * other entries by their addresses and its pictures by their files' hashes (both IDs are made afresh by each import),
 * the old addresses that lead to them and the collection's categories and tags.
 */
export function importedPostsDigest(before: ProjectState, after: ProjectState): number {
  const had = new Set(Object.keys(before.collections.posts?.entries ?? {}));
  const entries = Object.values(after.collections.posts?.entries ?? {}).filter((e) => !had.has(e.id));
  const slugs = new Map(entries.map((e) => [e.id, e.slug]));
  const hashes = new Map(Object.values(after.assets.assets).map((a) => [a.id, a.hash]));
  const canon = (v: unknown): unknown =>
    typeof v === 'string' ? (slugs.has(v) ? `entry:${slugs.get(v)}` : hashes.has(v) ? `asset:${hashes.get(v)}` : v) : v;
  const posts = entries.map(({ id: _id, ...e }) => e).sort((a, b) => a.slug.localeCompare(b.slug));
  const redirects = (after.site.redirects ?? []).filter((r) => !!r.entryId && slugs.has(r.entryId));
  return digestOf(
    JSON.stringify({ posts, redirects, taxonomies: after.collections.posts?.settings.taxonomies ?? null }, (_k, v: unknown) => canon(v))
  );
}

export const postsImport: Scenario = {
  name: 'postsImport',
  after: 'launch',
  memory: true,
  deadlineMs: 20 * 60_000,
  description: `The memory of every process of the app while a WordPress export of ${WP_POSTS.toLocaleString('en-US')} posts (about 16 MB, with its uploads folder) is read and reviewed in the Posts panel, with the review open, once it is cancelled, while the posts are imported and after; with the reader's own peak and the times of the read, the review and the import.`,
  async run(ctx) {
    const { win, fixture } = ctx;
    const probe = ctx.memory;
    if (!probe) throw new Error('the postsImport scenario was run without a memory probe');
    // Made once per machine, before anything is read.
    const exp = await wordpressExport();
    const wait = ctx.restoredAt + FILES_SETTLE_MS - Date.now();
    if (wait > 0) await sleep(wait);
    await openFromWelcome(ctx);
    const ready = (t: Trace) => {
      const asked = t.first('open.requested', inProc('renderer'));
      return asked ? t.first('canvas.ready', homeReady(fixture), asked.t) : undefined;
    };
    expect(ready(await ctx.waitTrace((t) => !!ready(t), 15_000)), 'the canvas never reported the home page ready to edit');
    await checkOpened(ctx);
    const before = await snapshotOf(win);
    expect(before, 'no project is open');
    const created = !before.state.collections.posts;
    // The Posts panel shown, as a person goes to import into it; its workspace save lands before the reading.
    await win.locator('.rail [aria-label="Content"]').click();
    await win.locator('.posts-panel').waitFor({ timeout: 15_000 });
    await sleep(WORKSPACE_SAVE_WAIT_MS);
    await probe.rest('canvas');
    await ctx.mark('scenario.start', { scenario: 'postsImport', export: exp.hash, bytes: exp.bytes });
    // From choosing the export to the review saying what it would bring.
    const digest = await probe.peak('read', async () => {
      await ctx.mark('postsImport.read', { scenario: 'postsImport' });
      await choosePostsImport(ctx, exp.file);
      return checkPostsReview(ctx, created);
    });
    await ctx.mark('postsImport.reviewed', { scenario: 'postsImport', digest });
    await probe.rest('review');
    const modal = win.locator('.modal');
    await modal.getByRole('button', { name: 'Cancel', exact: true }).click();
    await modal.waitFor({ state: 'detached', timeout: 15_000 });
    const cancelled = await snapshotOf(win);
    expect(cancelled?.revision === before.revision, 'cancelling the review changed the project');
    expect(!!cancelled.state.collections.posts === !created, 'cancelling the review made a Posts collection');
    await probe.rest('cancelled');
    // Read again, unsampled, and imported.
    await choosePostsImport(ctx, exp.file);
    const again = await checkPostsReview(ctx, created);
    expect(again === digest, 'the second review of the same export does not show what the first did');
    // The result stays open until acknowledged. Measure through the visible result, then dismiss it before
    // taking the resting sample. The old address and saved content checks below still apply after closing it.
    const result = modal.getByTestId('post-import-result-lead');
    await probe.peak('commit', async () => {
      await ctx.mark('postsImport.commit', { scenario: 'postsImport' });
      await modal.getByTestId('post-import-confirm').click();
      await result.waitFor({ timeout: POSTS_COMMIT_MS });
      await modal
        .getByRole('heading', { name: `Imported ${WP_POSTS.toLocaleString('en-US')} posts and ${WP_PAGES} pages`, exact: true })
        .waitFor({ timeout: 30_000 });
      expect((await result.innerText()).startsWith('The import is done.'), 'the result did not confirm a complete import');
    });
    await modal.getByRole('button', { name: 'Close', exact: true }).last().click();
    await modal.waitFor({ state: 'detached', timeout: 15_000 });
    const after = await snapshotOf(win);
    expect(after, 'no project is open after the import');
    const had = Object.keys(before.state.collections.posts?.entries ?? {}).length;
    const added = Object.values(after.state.collections.posts?.entries ?? {}).filter((e) => !before.state.collections.posts?.entries[e.id]);
    expect(added.length === WP_POSTS, `the import added ${added.length} posts, not ${WP_POSTS} (the collection had ${had})`);
    expect(after.revision === before.revision + 1, `the import moved the project ${after.revision - before.revision} revisions, not one`);
    expect(
      after.history.entries.filter((e) => e.applied).at(-1)?.label === `Import ${WP_POSTS} posts and ${WP_PAGES} pages`,
      'the import is not the last step in History'
    );
    const pageRoutes = Object.values(after.state.pages).map((p) => p.route);
    expect(
      Array.from({ length: WP_PAGES }, (_, i) => `/page-${i + 1}/`).every((r) => pageRoutes.includes(r)),
      `the import did not make the export's ${WP_PAGES} pages at their old addresses`
    );
    expect(
      added.filter((e) => e.draft).length === WP_DRAFTS,
      `the import added ${added.filter((e) => e.draft).length} drafts, not ${WP_DRAFTS}`
    );
    const pictures = Object.keys(after.state.assets.assets).length - Object.keys(before.state.assets.assets).length;
    expect(pictures === WP_PICTURES, `the import added ${pictures} pictures, not ${WP_PICTURES}`);
    const hadRules = new Set(before.state.site.redirects?.map((r) => r.from));
    checkImportAddresses(
      added,
      (after.state.site.redirects ?? []).filter((r) => !hadRules.has(r.from))
    );
    // Each post's text whole, its picture in it, on disk as in the project.
    const sample = wpPost(4);
    const entry = added.find((e) => e.slug === sample.slug);
    expect(entry && entry.title === sample.title, `the import has no post “${sample.title}”`);
    const types = entry.body.map((b) => b.type).join(',');
    expect(types === 'p,p,p,p,p,p,h2,p,p,p,p,p,ul,image,p,p,p,p,p,blockquote,h2,p,p,p,p', `the post's text came in as ${types}`);
    const file = join(ctx.projectDir, 'siteorigin', 'collections', 'posts', 'entries', `${entry.id}.json`);
    const stored = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { title?: unknown; body?: unknown[] }) : null;
    expect(stored?.title === sample.title && stored.body?.length === entry.body.length, 'the post on disk is not the one imported');
    const imported = importedPostsDigest(before.state, after.state);
    await ctx.mark('postsImport.imported', { scenario: 'postsImport', digest: imported });
    await probe.rest('imported');
    await ctx.mark('scenario.end', { scenario: 'postsImport' });
  },
  measure(trace, _fixture, readings = []) {
    const m = new Collector();
    const reading = (label: string, kind: 'rest' | 'peak' = 'rest') => readings.find((r) => r.label === label && r.kind === kind);
    for (const [label, kind] of POSTS_IMPORT_READINGS) readingMetrics(m, label, reading(label, kind));
    // What holding the review open costs, what a cancelled one leaves, and what the imported posts hold.
    growthMetrics(m, 'review', reading('canvas'), reading('review'));
    growthMetrics(m, 'cancel', reading('canvas'), reading('cancelled'));
    growthMetrics(m, 'import', reading('canvas'), reading('imported'));
    const start = m.need('scenario.start', trace.first('scenario.start', forScenario('postsImport', 'main')));
    const read = m.need('postsImport.read', trace.first('postsImport.read', forScenario('postsImport', 'main')));
    const reviewed = m.need('postsImport.reviewed', trace.first('postsImport.reviewed', forScenario('postsImport', 'main')));
    const commit = m.need('postsImport.commit', trace.first('postsImport.commit', forScenario('postsImport', 'main')));
    const imported = m.need('postsImport.imported', trace.first('postsImport.imported', forScenario('postsImport', 'main')));
    if (!start || !read || !reviewed || !commit || !imported) return m;
    // The first review: its read in the reader (with the reader's own peak), the reply's way back, and the plan.
    const reader = m.need('posts.reader', trace.first('posts.reader', inProc('main'), read.t, reviewed.t));
    const readSpan = m.need('posts.read', trace.first('posts.read', inProc('main'), read.t, reviewed.t));
    const review = m.need('posts.review', trace.first('posts.review', inProc('main'), read.t, reviewed.t));
    if (reader) {
      m.count('postsImport.readerPeakRss', Number(reader.attrs?.peakRss), 'memory');
      m.ms('postsImport.readerMs', Number(reader.attrs?.ms));
    }
    m.span('postsImport.readMs', readSpan);
    m.span('postsImport.reviewMs', review);
    if (readSpan && review) m.ms('postsImport.afterReadMs', (review.ms ?? 0) - (readSpan.ms ?? 0));
    m.ms('postsImport.reviewStallMax', stallMax(trace, read, reviewed));
    m.count('postsImport.reviewDigest', Number(reviewed.attrs?.digest));
    const committed = m.need(
      'controller.commitPostImport',
      trace.first('controller.commitPostImport', inProc('main'), commit.t, imported.t)
    );
    m.span('postsImport.commitMs', committed);
    m.ms('postsImport.commitStallMax', stallMax(trace, commit, imported));
    m.count('postsImport.importedDigest', Number(imported.attrs?.digest));
    return m;
  }
};

// ---------------------------------------------------------------------------
// photoReads
// ---------------------------------------------------------------------------

/** The windows `photoReads` takes a peak over, in order, each with the reading at rest that follows it. */
export const PHOTO_READ_WINDOWS = [
  ['select', 'selected'],
  ['save', 'saved'],
  ['heic', 'imported'],
  ['version', 'versioned']
] as const;
export type PhotoReadWindow = (typeof PHOTO_READ_WINDOWS)[number][0];
/** The favicon `photoReads` gives the site: a 12-megapixel photo, its file where an import puts it. */
export const LARGE_FAVICON_ID = 'img-perf-large-favicon';
const PHOTO_READS_ADDED_AT = '2026-01-04T00:00:00.000Z';
const PHOTO_READS_VERSION = 'Benchmark photo version';
export const libraryPhotoId = (i: number) => `img-library-${String(i).padStart(2, '0')}`;

/** The size a web-sized copy of a library photo is offered at: its longest side WEB_EDGE, upright. */
export function offeredSize(turned: boolean): string {
  const short = Math.round((WEB_EDGE * PHOTO_HEIGHT) / PHOTO_WIDTH);
  return turned ? `${short} × ${WEB_EDGE}` : `${WEB_EDGE} × ${short}`;
}

const atPhotoReads = (window: string, edge: 'start' | 'end', proc: 'main' | 'renderer') => (r: PerfRecord) =>
  r.proc === proc && r.attrs?.scenario === 'photoReads' && r.attrs?.window === window && r.attrs?.edge === edge;

/** The spans of `name` in the main process that ended in [from, to]. */
const mainSpans = (trace: Trace, name: string, from: PerfRecord | undefined, to: PerfRecord | undefined) =>
  from && to ? trace.all(name, inProc('main'), from.t, to.t) : [];

/**
 * Whole photos read for small answers (#1046): a library of 20 photos of 12 megapixels kept as they were taken, half
 * of them naming where, on a site whose favicon is a 12-megapixel photo. Not measured: the photos and the favicon
 * written where an import stores them and added as one change, the site's icons drawn from the favicon, and once its
 * file has settled a first save that reads it. Then four windows, each sampled for its peak and followed by a reading
 * at rest: each photo chosen in Assets in turn until its details say what a web-sized copy would be and, for those
 * that do, that it records where it was taken (`select`); the home hero's Heading changed in the Inspector until the
 * preview shows it (`save`); one HEIC photo added in Assets until it is in the library with its copies (`heic`); and a
 * version saved (`version`).
 */
export const photoReads: Scenario = {
  name: 'photoReads',
  after: 'open',
  memory: true,
  deadlineMs: 15 * 60_000,
  description: `Choose each of ${LIBRARY_COUNT} photos of 12 megapixels in Assets in turn, save an edit on a site whose favicon is a 12-megapixel photo, add a HEIC photo and save a version: the bytes of pictures each reads and the peak memory of the main process and the media worker in each, with a reading at rest after each.`,
  async run(ctx) {
    const { win, app, projectDir } = ctx;
    const probe = ctx.memory;
    if (!probe) throw new Error('photoReads was run without a memory probe');
    const at = (rel: string) => join(projectDir, ...rel.split('/'));
    const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    const first = await snapshotOf(win);
    expect(first, 'no project is open');
    const apply = async (operations: unknown[], label: string) => {
      const r = await win.evaluate(
        async ([ops, l]) => {
          const x = await (globalThis as unknown as EditorPage).builder.project.apply({ operations: ops as never }, { label: l });
          return x.ok ? { revision: x.revision } : { error: x.error?.message ?? 'no reason given' };
        },
        [operations, label] as const
      );
      if ('error' in r) throw new PredicateError(`${label} was refused: ${r.error}`);
      return r.revision as number;
    };
    // Not measured: the photos and the favicon where an import stores them, added and chosen as one change, then left
    // until every icon drawn from the favicon is on disk.
    const library = await libraryPhotos();
    const heic = (await scenarioHeicPhotos()).files[0];
    const sharp = (await import('sharp')).default;
    const records: Array<Record<string, unknown>> = [];
    for (const [n, p] of library.photos.entries()) {
      mkdirSync(dirname(at(p.file)), { recursive: true });
      writeFileSync(at(p.file), p.bytes);
      const [w, h] = p.turned ? [PHOTO_HEIGHT, PHOTO_WIDTH] : [PHOTO_WIDTH, PHOTO_HEIGHT];
      records.push({
        id: libraryPhotoId(n + 1),
        name: p.name,
        file: p.file,
        mime: 'image/jpeg',
        bytes: p.bytes.length,
        width: w,
        height: h,
        hash: sha(p.bytes),
        kind: 'image',
        createdAt: PHOTO_READS_ADDED_AT
      });
    }
    writeFileSync(at(library.favicon.file), library.favicon.bytes);
    const faviconAt = Date.now();
    const monogram = DRAWN_ICONS.map((rel) => (existsSync(at(rel)) ? readFileSync(at(rel)) : null));
    const favicon = {
      id: LARGE_FAVICON_ID,
      name: 'Large favicon',
      file: library.favicon.file,
      mime: 'image/jpeg',
      bytes: library.favicon.bytes.length,
      width: PHOTO_WIDTH,
      height: PHOTO_HEIGHT,
      hash: sha(library.favicon.bytes),
      kind: 'image',
      createdAt: PHOTO_READS_ADDED_AT
    };
    await apply(
      [
        ...records.map((asset) => ({ type: 'asset.add', asset })),
        { type: 'asset.add', asset: favicon },
        { type: 'site.update', favicon: LARGE_FAVICON_ID }
      ],
      'Benchmark library photos'
    );
    let drawn: Array<Buffer | null> = [];
    for (let i = 0; i < 240; i++) {
      drawn = DRAWN_ICONS.map((rel) => (existsSync(at(rel)) ? readFileSync(at(rel)) : null));
      if (drawn.every((b, k) => b && !(monogram[k] && b.equals(monogram[k]!)))) break;
      await sleep(250);
    }
    const undrawn = DRAWN_ICONS.filter((_, k) => !drawn[k] || (monogram[k] && drawn[k]!.equals(monogram[k]!)));
    expect(!undrawn.length, `the site’s icons were not drawn from the large favicon within 60 s: ${undrawn.join(', ')}`);
    // The save the window measures is not the first since the favicon settled: that one reads it once, as any save
    // does after its file has been written.
    await sleep(Math.max(0, faviconAt + FILES_SETTLE_MS - Date.now()));
    const primed = await apply(
      [
        {
          type: 'instance.setProp',
          owner: { kind: 'page', id: ctx.fixture.homePageId },
          nodeId: ctx.fixture.heroId,
          prop: 'heading',
          value: `Library heading ${ctx.iteration}`
        }
      ],
      'Benchmark first save'
    );
    await ctx.waitTrace((t) => !!t.first('canvas.revisionApplied', atRevision(primed)), 30_000);
    await settledAgain(ctx);
    // Assets shown on its images, as each window that uses it starts.
    await showSidebar(win, 'Assets');
    const search = win.locator('#editor-sidebar .asset-host').getByRole('searchbox', { name: 'Search images', exact: true });
    await search.waitFor({ timeout: 15_000 });
    await sleep(WORKSPACE_SAVE_WAIT_MS);
    await ctx.mark('scenario.start', { scenario: 'photoReads', photos: library.hash });
    await probe.rest('start');

    const windowed = async (window: PhotoReadWindow, rest: string, work: () => Promise<void>) => {
      await probe.peak(window, async () => {
        await ctx.mark('photoReads.window', { scenario: 'photoReads', window, edge: 'start' });
        await work();
        await ctx.mark('photoReads.window', { scenario: 'photoReads', window, edge: 'end' });
      });
      await probe.rest(rest);
    };
    const traceCount = async (name: string, from: string) => {
      const t = await ctx.waitTrace(() => true, 0);
      const start = t.first('photoReads.window', atPhotoReads(from, 'start', 'main'));
      return start ? t.all(name, inProc('main'), start.t).length : 0;
    };

    // select: each photo found by its name in Assets, chosen, until its details say what a web-sized copy would be and
    // the main process has answered what metadata it carries; then back to the grid.
    await windowed('select', 'selected', async () => {
      for (const [n, p] of library.photos.entries()) {
        const id = libraryPhotoId(n + 1);
        await search.fill(p.name);
        const tile = win.locator(`${ASSET_BODY} .asset-grid [data-asset="${id}"]`);
        await tile.waitFor({ timeout: 15_000 });
        await tile.click();
        const name = win.locator('#editor-sidebar .asset-detail .asset-ident h4');
        await name.waitFor({ timeout: 15_000 });
        expect(((await name.textContent()) ?? '').trim() === p.name, `choosing ${p.name} opened “${await name.textContent()}”`);
        const offer = win.getByTestId('asset-web-copy');
        await offer.waitFor({ timeout: 60_000 }).catch(() => undefined);
        const note = ((await win.getByTestId('asset-large-note').textContent()) ?? '').replace(/\s+/g, ' ');
        expect(await offer.count(), `${p.name}'s details offer no web-sized copy: “${note}”`);
        expect(
          note.includes(`A web-sized copy (JPEG, ${offeredSize(p.turned)}) keeps it light.`),
          `${p.name}'s details do not offer a ${offeredSize(p.turned)} JPEG: “${note}”`
        );
        for (let i = 0; i < 300 && (await traceCount('controller.photoMetadata', 'select')) < n + 1; i++) await sleep(100);
        expect(
          (await traceCount('controller.photoMetadata', 'select')) === n + 1,
          `the main process answered ${await traceCount('controller.photoMetadata', 'select')} questions about photos' metadata, not ${n + 1}`
        );
        const located = win.getByTestId('asset-location-note');
        if (p.located) await located.waitFor({ timeout: 15_000 }).catch(() => undefined);
        else await sleep(100);
        expect(
          (await located.count()) === (p.located ? 1 : 0),
          `${p.name}'s details ${p.located ? 'do not say' : 'say'} it records where it was taken`
        );
        await win.locator('#editor-sidebar .asset-detail .asset-back').click();
        await search.waitFor({ timeout: 15_000 });
      }
      await search.fill('');
    });
    expect(
      (await traceCount('controller.webCopyPlan', 'select')) >= LIBRARY_COUNT,
      `the main process weighed ${await traceCount('controller.webCopyPlan', 'select')} web-sized copies, not ${LIBRARY_COUNT}`
    );

    // save: the home hero's Heading changed in the Inspector, until the preview shows it; the site keeps its icons.
    const heading = `Photo reads heading ${ctx.iteration}`;
    const hero = win.getByRole('treeitem', { name: 'Split hero' }).first();
    if (!(await hero.isVisible())) await win.getByRole('button', { name: 'Layers', exact: true }).first().click();
    await hero.click();
    await showRailView(win, 'inspect');
    const field = win.getByRole('textbox', { name: 'Heading', exact: true }).first();
    await field.waitFor({ timeout: 15_000 });
    await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
    const beforeSave = (await snapshotOf(win))!;
    await windowed('save', 'saved', async () => {
      await field.fill(heading);
      await win.keyboard.press('Tab');
      await preview(win).getByRole('heading', { name: heading, exact: true, level: 1 }).first().waitFor({ timeout: 60_000 });
      await ctx.waitTrace((t) => !!t.first('canvas.revisionApplied', atRevision(beforeSave.revision + 1)), 30_000);
      await sleep(ctx.settleMs);
    });
    const saved = (await snapshotOf(win))!;
    expect(
      saved.revision === beforeSave.revision + 1,
      `the edit left the project at revision ${saved.revision}, not ${beforeSave.revision + 1}`
    );
    expect(
      findHeading(saved.state.pages[ctx.fixture.homePageId], ctx.fixture.heroId)?.heading === heading,
      'the project does not hold the new heading'
    );
    const doc = join(projectDir, 'siteorigin', 'pages', `${ctx.fixture.homePageId}.json`);
    expect(
      findHeading(JSON.parse(readFileSync(doc, 'utf8')), ctx.fixture.heroId)?.heading === heading,
      'the home page’s document on disk does not hold the new heading'
    );
    expect(saved.state.site.favicon === LARGE_FAVICON_ID, 'the site lost its favicon');
    for (const [k, rel] of DRAWN_ICONS.entries())
      expect(existsSync(at(rel)) && readFileSync(at(rel)).equals(drawn[k]!), `the site’s icon ${rel} changed with the edit`);

    // heic: one HEIC photo added in Assets, the review confirmed, until it is in the library with its copies.
    await showSidebar(win, 'Assets');
    const back = win.locator('#editor-sidebar .asset-detail .asset-back');
    if (await back.count()) await back.first().click();
    const add = win
      .locator('#editor-sidebar')
      .getByRole('button', { name: /Add images/ })
      .first();
    await add.waitFor({ timeout: 15_000 });
    const set = (await app.evaluate(desktopInMain, {
      op: 'setAnswers',
      answers: [{ dialog: 'open', selection: 'files', paths: [heic] }],
      request: null
    } satisfies DesktopCall)) as { error?: string };
    if (set.error) throw new Error(`The file chooser could not be answered: ${set.error}`);
    await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
    const had = new Set(Object.keys((await snapshotOf(win))!.state.assets.assets));
    let added: ImportedRecord[] = [];
    await windowed('heic', 'imported', async () => {
      await add.click();
      const confirm = win.getByTestId('import-review-add');
      await confirm.waitFor({ timeout: 60_000 });
      expect(
        (await win.locator('.modal [data-testid="import-review-row"].convert').count()) === 1,
        'the import review does not convert the HEIC photo'
      );
      await confirm.click();
      const deadline = Date.now() + SCENARIO_IMPORT_MS;
      while (Date.now() < deadline) {
        const snap = await snapshotOf(win);
        added = Object.values((snap?.state.assets.assets ?? {}) as Record<string, ImportedRecord>).filter((a) => !had.has(a.id));
        if (added.length === 1 && !copiesProblem(added[0])) break;
        await sleep(50);
      }
      await sleep(ctx.settleMs);
    });
    expect(added.length === 1, `${added.length} images reached the library from one HEIC photo`);
    const [w, h] = storedPhotoSize('heic', photoSpec(1).turned);
    const rec = added[0];
    expect(
      rec.mime === 'image/jpeg' && rec.width === w && rec.height === h,
      `the HEIC photo was added as a ${rec.width} × ${rec.height} ${rec.mime}, not a ${w} × ${h} JPEG`
    );
    const problem = copiesProblem(rec);
    expect(!problem, `the HEIC photo has ${problem}`);
    for (const f of [{ file: rec.file, width: w }, ...(rec.variants ?? [])]) {
      expect(existsSync(at(f.file)), `${f.file} is not in the project`);
      const meta = await sharp(at(f.file)).metadata();
      expect(meta.width === f.width, `${f.file} is ${meta.width} wide, not ${f.width}`);
    }

    // version: a version saved, as History's Save version saves one, holding every photo as it is on disk.
    const key = (await snapshotOf(win))!.workspaceKey ?? '';
    let id: string | undefined;
    await windowed('version', 'versioned', async () => {
      const r = await win.evaluate(([name, k]) => (globalThis as unknown as EditorPage).builder.project.saveVersion(name, k), [
        PHOTO_READS_VERSION,
        key
      ] as const);
      expect(r.ok && r.id, `saving a version failed: ${r.message ?? 'no reason given'}`);
      id = r.id;
    });
    const list = JSON.parse(readFileSync(join(projectDir, '.siteorigin', 'versions', 'versions.json'), 'utf8')) as {
      versions: Array<{ id: string; name: string; media: Record<string, string | null> }>;
    };
    const version = list.versions.find((v) => v.id === id);
    expect(version && version.name === PHOTO_READS_VERSION, 'the saved version is not in the list');
    for (const f of [...library.photos.map((p) => p.file), library.favicon.file, rec.file]) {
      const want = sha(readFileSync(at(f)));
      expect(version.media[f] === want, `the saved version holds ${f} as ${version.media[f] ?? 'nothing'}, not the file on disk`);
      const object = join(projectDir, '.siteorigin', 'versions', 'objects', want);
      expect(existsSync(object) && sha(readFileSync(object)) === want, `the saved version's copy of ${f} is not the file on disk`);
    }
    await ctx.mark('scenario.end', { scenario: 'photoReads' });
    await ctx.waitTrace(
      (t) =>
        !!t.first('scenario.end', forScenario('photoReads', 'renderer')) && !!t.first('scenario.end', forScenario('photoReads', 'main'))
    );
  },
  measure(trace, _fixture, readings = []) {
    const m = new Collector();
    // Only from a build that counts the bytes of pictures it reads: the saves before the windows read the new favicon.
    const startMain = m.need('scenario.start (main)', trace.first('scenario.start', forScenario('photoReads', 'main')));
    if (startMain && !(counter(startMain, 'media.readBytes') > 0)) m.need('media.readBytes (counted before the windows)', undefined);
    const byLabel = new Map(readings.map((r) => [r.label, r]));
    readingMetrics(m, 'start', byLabel.get('start'));
    for (const [window, rest] of PHOTO_READ_WINDOWS) {
      readingMetrics(m, window, byLabel.get(window));
      readingMetrics(m, rest, byLabel.get(rest));
      const start = m.need(`photoReads.window ${window} start`, trace.first('photoReads.window', atPhotoReads(window, 'start', 'main')));
      const end = m.need(`photoReads.window ${window} end`, trace.first('photoReads.window', atPhotoReads(window, 'end', 'main')));
      const p = `photoReads.${window}`;
      m.count(`${p}.mediaReads`, counter(end, 'media.reads') - counter(start, 'media.reads'));
      m.count(`${p}.mediaReadBytes`, counter(end, 'media.readBytes') - counter(start, 'media.readBytes'), 'bytes');
      m.count(`${p}.faviconReads`, counter(end, 'favicon.read') - counter(start, 'favicon.read'));
      m.count(`${p}.faviconReadBytes`, counter(end, 'favicon.readBytes') - counter(start, 'favicon.readBytes'), 'bytes');
      m.count(`${p}.filesRead`, counter(end, 'files.read') - counter(start, 'files.read'));
      m.count(`${p}.hashedBytes`, counter(end, 'files.hashedBytes') - counter(start, 'files.hashedBytes'), 'bytes');
      const asked = mainSpans(trace, 'media.request', start, end);
      m.count(`${p}.workerRequests`, asked.length);
      m.count(
        `${p}.workerDecodes`,
        asked.reduce((n, r) => n + (typeof r.attrs?.decodes === 'number' ? r.attrs.decodes : 0), 0)
      );
      // What the worker read from files it was given by path; a build whose worker never says is missing, never a zero.
      if (asked.some((r) => typeof r.attrs?.readBytes !== 'number'))
        m.need(`${p}.workerReadBytes (a worker request that did not say what it read)`, undefined);
      else
        m.count(
          `${p}.workerReadBytes`,
          asked.reduce((n, r) => n + (r.attrs!.readBytes as number), 0),
          'bytes'
        );
      if (start && end) m.ms(`${p}.ms`, end.t - start.t);
      m.ms(`${p}.mainStallMax`, stallMax(trace, start, end));
    }
    // Each photo's two questions, answered in the main process (medians), and how many were asked.
    const sStart = trace.first('photoReads.window', atPhotoReads('select', 'start', 'main'));
    const sEnd = trace.first('photoReads.window', atPhotoReads('select', 'end', 'main'));
    const metadata = mainSpans(trace, 'controller.photoMetadata', sStart, sEnd);
    const plans = mainSpans(trace, 'controller.webCopyPlan', sStart, sEnd);
    if (metadata.length < LIBRARY_COUNT || plans.length < LIBRARY_COUNT)
      m.need(`controller.photoMetadata and webCopyPlan spans (${metadata.length} and ${plans.length} of ${LIBRARY_COUNT})`, undefined);
    m.count('photoReads.select.metadataAnswers', metadata.length);
    m.count('photoReads.select.planAnswers', plans.length);
    m.count('photoReads.select.located', metadata.filter((r) => r.attrs?.location === true).length);
    m.ms('photoReads.select.metadataMs', median(metadata.map((r) => r.ms ?? NaN)));
    m.ms('photoReads.select.planMs', median(plans.map((r) => r.ms ?? NaN)));
    return m;
  }
};

/** The composer's chip says the next edit may change the whole site. */
async function expectChip(win: Page) {
  const chip = win.getByRole('button', { name: /^What the AI may change: Whole site/ });
  await chip
    .first()
    .waitFor({ timeout: 5_000 })
    .catch(() => undefined);
  expect(await chip.count(), 'the composer does not say the request may change the whole site');
}

// ---------------------------------------------------------------------------
// sourceSync
// ---------------------------------------------------------------------------

/** The readings `sourceSync` takes, in order, and their kinds. */
export const SOURCE_SYNC_READINGS = [
  ['ready', 'rest'],
  ['sync', 'peak'],
  ['synced', 'rest']
] as const;
/** The collection the source syncs into, the source, and the secret it signs in with. */
const SYNC_COLLECTION = 'benchmark-photos';
const SYNC_SOURCE = 'benchmark-photos';
const SYNC_SECRET = 'benchmark-token';
/**
 * How the server sends a picture: in pieces this large, one every 16 ms (about 16 MB/s, a 128 Mbit/s connection), so the
 * 40 take some 8 s: the sync worker lives through several of the peak's samples even when a busy machine spaces them
 * seconds apart.
 */
const SYNC_CHUNK = 256 * 1024;
const SYNC_CHUNK_MS = 16;

/**
 * Record `i` (from 1) as the source's server at `origin` sends it: its picture at that server too, a source on this
 * computer's own origin, which a sync reads its pictures from (src/main/sources/protocol.ts loopbackOrigin).
 */
const syncRecord = (i: number, origin: string) => {
  const n = String(i).padStart(2, '0');
  return {
    id: `photo-${n}`,
    title: `Benchmark photo ${n}`,
    slug: `benchmark-photo-${n}`,
    image: { url: `${origin}/photos/${syncPhotoName(i)}`, alt: `Benchmark photo ${n}` }
  };
};
/** What the library calls picture `i`: its file's name, as a sync names a picture the source gives no name (sync.ts pictureName). */
export const syncPictureName = (i: number) =>
  syncPhotoName(i)
    .replace(/\.jpg$/, '')
    .replace(/-/g, ' ');

/** What the source's server was asked. */
interface SourceServed {
  /** Asks for the records, and how many came with the source's credential. */
  records: number;
  signed: number;
  /** Asks for each picture, by its file name, and how many carried any credential (none should). */
  pictures: Map<string, number>;
  pictureBytes: number;
  credentialed: number;
}

/**
 * The source's server, on loopback: its records at /records to a request bearing `token`, and its pictures at
 * /photos/<name>, paced as a fast connection sends them. Records only ever name pictures at the server's own origin.
 */
async function sourceServer(
  token: string,
  pictures: ReadonlyMap<string, Buffer>
): Promise<{ port: number; url: string; served: SourceServed; close(): Promise<void> }> {
  const served: SourceServed = { records: 0, signed: 0, pictures: new Map(), pictureBytes: 0, credentialed: 0 };
  // Named once the server has its port, before any request can come.
  let records = '';
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (req.method === 'GET' && path === '/records') {
      served.records++;
      if (req.headers.authorization !== `Bearer ${token}`) return void res.writeHead(401).end();
      served.signed++;
      return void res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(records) }).end(records);
    }
    const name = /^\/photos\/([a-z0-9-]+\.jpg)$/.exec(path)?.[1];
    const bytes = req.method === 'GET' && name ? pictures.get(name) : undefined;
    if (!name || !bytes) return void res.writeHead(404).end();
    served.pictures.set(name, (served.pictures.get(name) ?? 0) + 1);
    if (req.headers.authorization || req.headers.cookie) served.credentialed++;
    // Counted once the whole picture has gone: a response cut short sent less than its bytes.
    res.once('finish', () => (served.pictureBytes += bytes.length));
    res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': bytes.length });
    for (let at = 0; at < bytes.length && !res.destroyed; at += SYNC_CHUNK) {
      if (at > 0) await sleep(SYNC_CHUNK_MS);
      const piece = bytes.subarray(at, at + SYNC_CHUNK);
      // Ended with its last piece: the response is done before the client can have read all of it (and gone).
      if (at + SYNC_CHUNK >= bytes.length) res.end(piece);
      else if (!res.write(piece))
        await new Promise<void>((r) => {
          // Whichever comes first, and the other listener taken off with it.
          const go = () => {
            res.off('drain', go);
            res.off('close', go);
            r();
          };
          res.once('drain', go);
          res.once('close', go);
        });
    }
  };
  const server = createServer((req, res) => void handle(req, res).catch(() => res.destroy()));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as { port: number }).port;
  records = JSON.stringify(Array.from({ length: SYNC_PHOTO_COUNT }, (_, n) => syncRecord(n + 1, `http://127.0.0.1:${port}`)));
  return {
    port,
    url: `http://127.0.0.1:${port}/records`,
    served,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      })
  };
}

export const sourceSync: Scenario = {
  name: 'sourceSync',
  after: 'open',
  memory: true,
  deadlineMs: 20 * 60_000,
  description: `The memory of the app's processes, the main process's and the sync worker's above all, while an external source whose ${SYNC_PHOTO_COUNT} records each show a camera-sized photo (about 3 MB) is synced into an empty collection from a server on this computer: at rest with the source saved, at its peak through the sync, and at rest after it.`,
  async run(ctx) {
    const { win } = ctx;
    const probe = ctx.memory;
    if (!probe) throw new Error('sourceSync was run without a memory probe');
    const before = await snapshotOf(win);
    expect(before, 'no project is open');
    // Not measured: the photos, the source's server (its pictures at its own origin), an empty collection,
    // the source's secret, and its settings tested and saved as Connect source saves them.
    const photos = await syncPhotos();
    const bytes = new Map(photos.files.map((f) => [basename(f), readFileSync(f)]));
    const token = randomBytes(24).toString('base64url');
    const server = await sourceServer(token, bytes);
    try {
      const opening = before.workspaceKey;
      const made = await win.evaluate(
        (a) =>
          (globalThis as unknown as EditorPage).builder.project.apply(
            {
              operations: [
                {
                  type: 'collection.create',
                  collectionId: a.collection,
                  name: 'Benchmark photos',
                  kind: 'structured',
                  pages: { detail: false, archive: false }
                }
              ]
            } as never,
            { label: 'Benchmark collection' }
          ),
        { collection: SYNC_COLLECTION }
      );
      expect(made.ok, `the collection was not made: ${made.error?.message ?? ''}`);
      const secret = await win.evaluate(
        (a) => (globalThis as unknown as EditorPage).builder.project.setSourceSecret(a.name, a.value, a.opening),
        { name: SYNC_SECRET, value: token, opening }
      );
      expect(secret.ok, `the source's secret was not kept: ${secret.message ?? ''}`);
      const draft = {
        sourceId: SYNC_SOURCE,
        name: 'Benchmark photos',
        adapter: 'rest',
        collectionId: SYNC_COLLECTION,
        config: { url: server.url, headers: { Authorization: `Bearer \${secret:${SYNC_SECRET}}` } },
        mapping: { featuredImageUrl: 'image.url', featuredImageAlt: 'image.alt' }
      };
      const saved = await win.evaluate(
        (a) => (globalThis as unknown as EditorPage).builder.project.saveSource(a.draft as never, a.opening, null),
        { draft, opening }
      );
      expect(saved.ok, `the source was not saved: ${'message' in saved ? saved.message : ''}`);
      await ctx.waitTrace((t) => !!t.first('renderer.commit', atRevision(saved.revision)), 30_000);
      const fetched = () => server.served.pictures.size;
      const asked = () => [server.served.records, server.served.signed];
      expect(fetched() === 0, 'testing the source fetched a picture');
      expect(
        asked().join() === '1,1',
        `testing the source asked for its records ${server.served.records} times (${server.served.signed} signed in), not once, signed in`
      );
      const had = new Set(Object.keys(before.state.assets.assets));
      await probe.rest('ready');
      const result = await probe.peak('sync', () =>
        win.evaluate((a) => (globalThis as unknown as EditorPage).builder.project.syncSource(a.source, a.opening), {
          source: SYNC_SOURCE,
          opening
        })
      );
      const peak = probe.readings.at(-1);
      await probe.rest('synced');
      // The sync brought in every record and every picture, once each, and the worker that fetched them was seen.
      expect(result.ok, `the sync failed: ${'message' in result ? result.message : ''}`);
      expect(
        result.created === SYNC_PHOTO_COUNT && result.updated === 0 && result.removed === 0 && result.images === SYNC_PHOTO_COUNT,
        `the sync made ${result.created} entries and ${result.images} images, not ${SYNC_PHOTO_COUNT} of each`
      );
      expect(peak?.label === 'sync' && (peak.roles.sourceSync?.processes ?? 0) >= 1, 'the sync worker was never seen while the sync ran');
      expect(
        server.served.signed === 2 && server.served.records === 2,
        `the records were asked for ${server.served.records} times (${server.served.signed} signed in), not twice (the test and the sync), signed in`
      );
      expect(
        fetched() === SYNC_PHOTO_COUNT && [...server.served.pictures.values()].every((n) => n === 1),
        'not every picture was fetched exactly once'
      );
      expect(server.served.credentialed === 0, 'a picture was asked for with the source’s credential');
      const after = await snapshotOf(win);
      expect(
        after && after.revision === saved.revision + 1,
        `the sync left the project at revision ${after?.revision}, not one past ${saved.revision}`
      );
      const entries = Object.values(after.state.collections[SYNC_COLLECTION]?.entries ?? {});
      expect(entries.length === SYNC_PHOTO_COUNT, `the collection holds ${entries.length} entries, not ${SYNC_PHOTO_COUNT}`);
      // Each entry shows its own photo: the library image named after its file, holding the very bytes served, on disk.
      const library = JSON.parse(readFileSync(join(ctx.projectDir, 'siteorigin', 'assets.json'), 'utf8')) as {
        assets:
          | Record<string, { id: string; name: string; file: string; hash: string; bytes: number }>
          | Array<{ id: string; name: string; file: string; hash: string; bytes: number }>;
      };
      const onDisk = Array.isArray(library.assets) ? library.assets : Object.values(library.assets);
      for (let i = 1; i <= SYNC_PHOTO_COUNT; i++) {
        const record = syncRecord(i, `http://127.0.0.1:${server.port}`);
        const entry = entries.find((e) => e.source?.externalId === record.id);
        expect(entry, `no entry came from record ${record.id}`);
        const asset = entry.featuredImage ? after.state.assets.assets[entry.featuredImage] : undefined;
        const served = bytes.get(syncPhotoName(i))!;
        expect(asset && asset.name === syncPictureName(i), `${record.id}'s entry does not show the library image “${syncPictureName(i)}”`);
        expect(
          asset.hash === createHash('sha256').update(served).digest('hex') && asset.bytes === served.length,
          `${record.id}'s library image is not the picture served`
        );
        const file = join(ctx.projectDir, asset.file);
        expect(
          existsSync(file) && createHash('sha256').update(readFileSync(file)).digest('hex') === asset.hash,
          `${record.id}'s picture is not on disk as served`
        );
        expect(
          onDisk.some((a) => a.id === asset.id),
          `${record.id}'s library image is not in assets.json`
        );
      }
      // The sync added these images and no other, each with every responsive copy an import of its size makes, on disk.
      const added = onDisk.filter((a) => !had.has(a.id));
      const shown = new Set(entries.map((e) => e.featuredImage));
      expect(
        added.length === SYNC_PHOTO_COUNT && added.every((a) => shown.has(a.id)),
        `the sync added ${added.length} library images, not the ${SYNC_PHOTO_COUNT} its entries show`
      );
      for (const a of added) {
        const record = after.state.assets.assets[a.id];
        const wrong = record.width === PHOTO_WIDTH ? copiesProblem(record) : `it is ${record.width} pixels wide, not ${PHOTO_WIDTH}`;
        expect(!wrong, `“${record.name}” was not given its responsive copies: ${wrong}`);
        expect(
          (record.variants ?? []).every((v) => existsSync(join(ctx.projectDir, v.file))),
          `a responsive copy of “${record.name}” is not on disk`
        );
      }
      // In the order the records are: the library lists the new images as the sync added them.
      expect(
        added.map((a) => a.name).join('\n') === Array.from({ length: SYNC_PHOTO_COUNT }, (_, n) => syncPictureName(n + 1)).join('\n'),
        'the library does not list the synced images in the records’ order'
      );
      await ctx.mark('sourceSync.served', {
        scenario: 'sourceSync',
        pictures: [...server.served.pictures.values()].reduce((a, b) => a + b, 0),
        pictureBytes: server.served.pictureBytes,
        records: server.served.records,
        // Which photos were served, so a set drawn otherwise is never compared as the same work.
        photos: parseInt(photos.hash.slice(0, 8), 16)
      });
      await ctx.waitTrace((t) => !!t.first('sourceSync.served', inProc('main')), 15_000);
    } finally {
      await server.close();
    }
  },
  measure(trace, _fixture, readings = []) {
    const m = new Collector();
    const reading = (label: string, kind: 'rest' | 'peak' = 'rest') => readings.find((r) => r.label === label && r.kind === kind);
    for (const [label, kind] of SOURCE_SYNC_READINGS) readingMetrics(m, label, reading(label, kind));
    // What the sync added at its peak over the app at rest before it, and what it left once done.
    growthMetrics(m, 'sync', reading('ready'), reading('sync', 'peak'));
    growthMetrics(m, 'synced', reading('ready'), reading('synced'));
    const span = m.need(
      'source.sync',
      trace.first('source.sync', (r) => r.kind === 'span' && r.proc === 'main')
    );
    m.span('sourceSync.ms', span);
    const number = (r: PerfRecord | undefined, key: string): number | undefined => {
      const v = r?.attrs?.[key];
      if (r && typeof v !== 'number') m.need(`${r.name} ${key}`, undefined);
      return typeof v === 'number' ? v : undefined;
    };
    const counted = (name: string, r: PerfRecord | undefined, key: string, unit: 'count' | 'bytes' = 'count') => {
      const v = number(r, key);
      if (v !== undefined) m.count(name, v, unit);
    };
    counted('sourceSync.images', span, 'images');
    const served = m.need('sourceSync.served', trace.first('sourceSync.served', inProc('main')));
    counted('sourceSync.picturesServed', served, 'pictures');
    counted('sourceSync.pictureBytesServed', served, 'pictureBytes', 'bytes');
    counted('sourceSync.recordRequests', served, 'records');
    counted('sourceSync.photosDigest', served, 'photos');
    return m;
  }
};

/** The scenarios that show every panel, Insert among them, before `thumbs` could run in the same launch. */
const PANEL_TOURS = ['firstShow', 'panels', 'panelsInUse'] as const;

// ---------------------------------------------------------------------------
// studioEdit
// ---------------------------------------------------------------------------

/** The project component the studioEdit scenario makes, then edits in Component Studio. */
export const STUDIO_CARD = 'Benchmark card';
/** Its Heading property's starting content, as the studio first shows it. */
export const STUDIO_HEADING = 'Benchmark studio heading';
/** The steps of studioEdit, each one edit timed to the studio's preview showing it. */
export const STUDIO_STEPS = ['content', 'style'] as const;
type StudioStep = (typeof STUDIO_STEPS)[number];

/** The design the scenario makes: a heading showing a property, a paragraph, and a theme component placed in it. */
const studioCardOps = () => [
  {
    type: 'component.upsert',
    name: STUDIO_CARD,
    properties: { heading: { type: 'string', label: 'Heading', default: STUDIO_HEADING } },
    nodes: [
      { kind: 'element', id: 'root', tag: 'section', children: ['title', 'body', 'cta'] },
      { kind: 'text', id: 'title', tag: 'h2', text: { $prop: 'heading' } },
      { kind: 'text', id: 'body', tag: 'p', text: 'A project component the benchmark edits in Component Studio.' },
      { kind: 'instance', id: 'cta', definitionId: 'foundation.cta.banner' }
    ]
  }
];

/** What the studio's frame fetched since `since` (epoch ms): every request, the preview's own files, and those its cache answered. */
async function studioFetches(win: Page, since: number): Promise<{ requests: number; previewRequests: number; cachedRequests: number }> {
  return preview(win)
    .locator('html')
    .evaluate((_, from) => {
      const p = (
        globalThis as unknown as {
          performance: { timeOrigin: number; getEntriesByType(t: string): { name: string; startTime: number; transferSize: number }[] };
        }
      ).performance;
      const rs = p.getEntriesByType('resource').filter((r) => p.timeOrigin + r.startTime >= from);
      return {
        requests: rs.length,
        previewRequests: rs.filter(
          (r) => r.name.includes('/.siteorigin/cache/dev/isolated/') || r.name.includes('siteorigin-component-preview')
        ).length,
        cachedRequests: rs.filter((r) => r.transferSize === 0).length
      };
    }, since);
}

/**
 * One edit in Component Studio, bracketed as `step`, until the studio's preview shows it: `act` makes the edit,
 * `shows` is true once the preview's frame shows it. Checks that the project moved exactly one revision and that the
 * preview the studio says it shows is of that revision or later.
 */
async function studioStep(ctx: ScenarioContext, step: StudioStep, act: () => Promise<void>, shows: () => Promise<boolean>) {
  const { win } = ctx;
  const before = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
  expect(before, 'no project is open');
  const target = before.revision + 1;
  await ctx.mark('studioEdit.step', { scenario: 'studioEdit', step, phase: 'start' });
  const since = Date.now();
  await act();
  for (const end = Date.now() + 60_000; !(await shows().catch(() => false));) {
    expect(Date.now() < end, `the studio's preview did not show the ${step} edit within 60 s`);
    await sleep(25);
  }
  const t = await ctx.waitTrace(
    (tr) => !!tr.first('studio.shown', (r) => r.proc === 'renderer' && typeof r.attrs?.revision === 'number' && r.attrs.revision >= target),
    30_000
  );
  expect(
    t.first('studio.shown', (r) => r.proc === 'renderer' && typeof r.attrs?.revision === 'number' && r.attrs.revision >= target),
    `the studio never said it shows revision ${target} after the ${step} edit`
  );
  const after = await win.evaluate(() => (globalThis as unknown as EditorPage).builder.project.snapshot());
  expect(after && after.revision === target, `the ${step} edit left the project at revision ${after?.revision}, not ${target}`);
  const fetched = await studioFetches(win, since);
  await sleep(ctx.settleMs);
  await ctx.mark('studioEdit.step', { scenario: 'studioEdit', step, phase: 'end', ...fetched });
  return after;
}

export const studioEdit: Scenario = {
  name: 'studioEdit',
  after: 'open',
  description: `Make a project component, open it in Component Studio, then change its Heading’s starting content and its heading’s alignment in the Inspector, each until the studio’s preview shows it.`,
  async run(ctx) {
    const { win, projectDir } = ctx;
    // Not timed: the component is made and opened in the studio, and its heading picked in the preview.
    const made = await win.evaluate(
      (operations) =>
        (globalThis as unknown as EditorPage).builder.project.apply({ operations } as never, { label: 'Make benchmark card' }),
      studioCardOps()
    );
    expect(made.ok, `the benchmark card could not be made: ${JSON.stringify(made).slice(0, 300)}`);
    const definitionId = (made as { results?: { definitionId?: string }[] }).results?.[0]?.definitionId;
    expect(typeof definitionId === 'string', 'making the benchmark card returned no component');
    await win.keyboard.press('ControlOrMeta+K');
    const input = win.getByRole('combobox', { name: 'Search pages, sections, content and commands' });
    await input.waitFor({ timeout: 15_000 });
    await input.fill(`Open ${STUDIO_CARD} in Component Studio`);
    await win
      .getByRole('option', { name: new RegExp(`Open ${STUDIO_CARD} in Component Studio`) })
      .first()
      .waitFor({ timeout: 15_000 });
    await win.keyboard.press('Enter');
    // The studio's frame, showing the component on its own (not the page it replaces), with its heading.
    await win.locator('.frame-box iframe[src*="/__siteorigin/component/"]').first().waitFor({ timeout: 60_000 });
    await preview(win).getByRole('heading', { name: STUDIO_HEADING, exact: true }).first().waitFor({ timeout: 60_000 });
    const heading = preview(win).locator('h2').first();
    expect(
      (await heading.textContent())?.trim() === STUDIO_HEADING,
      `the studio shows “${await heading.textContent()}”, not the card’s heading`
    );
    await showRailView(win, 'inspect');
    const field = win.locator('#dock-panel-inspect').getByRole('textbox', { name: 'Heading', exact: true }).first();
    // A pick made a moment before the studio's frame takes picks selects nothing: picked again until the Inspector has it.
    for (let tries = 0; !(await field.isVisible()); tries++) {
      expect(tries < 10, 'picking the card’s heading in the studio never selected it');
      await heading.click();
      await field.waitFor({ timeout: 3_000 }).catch(() => undefined);
    }
    await sleep(Math.max(ctx.settleMs, WORKSPACE_SAVE_WAIT_MS));
    await ctx.mark('scenario.start', { scenario: 'studioEdit' });
    const doc = () => {
      const file = join(projectDir, 'siteorigin', 'components', definitionId!, 'component.json');
      return existsSync(file) ? readFileSync(file, 'utf8') : '';
    };

    // The property's starting content, as the studio's sample shows it.
    const text = `Studio heading ${ctx.iteration}`;
    const one = await studioStep(
      ctx,
      'content',
      async () => {
        await field.fill(text);
        await win.keyboard.press('Tab');
      },
      async () => (await heading.textContent({ timeout: 1000 }))?.trim() === text
    );
    const def = one.state.components[definitionId!] as { properties: Record<string, { default?: unknown }> } | undefined;
    expect(def?.properties.heading?.default === text, 'the project does not hold the new starting content');
    expect(
      (JSON.parse(doc() || '{}') as { properties?: Record<string, { default?: unknown }> }).properties?.heading?.default === text,
      'the component’s document on disk does not hold the new starting content'
    );

    // A style of the heading, for every placement.
    const align = win.locator('#dock-panel-inspect').getByRole('combobox', { name: 'Alignment', exact: true }).first();
    await align.waitFor({ timeout: 15_000 });
    const two = await studioStep(
      ctx,
      'style',
      () => align.selectOption({ label: 'Center' }).then(() => undefined),
      async () =>
        (await heading.evaluate(
          (el) => (globalThis as unknown as { getComputedStyle(e: unknown): { textAlign: string } }).getComputedStyle(el).textAlign,
          undefined,
          { timeout: 1000 }
        )) === 'center'
    );
    expect(JSON.stringify(two.state.components[definitionId!]).includes('center'), 'the project does not hold the heading’s new alignment');
    expect(doc().includes('center'), 'the component’s document on disk does not hold the heading’s new alignment');
    expect((await heading.textContent())?.trim() === text, 'the studio no longer shows the starting content after the style edit');
    await ctx.mark('scenario.end', { scenario: 'studioEdit' });
    await ctx.waitTrace(
      (t) =>
        !!t.first('scenario.end', forScenario('studioEdit', 'renderer')) && !!t.first('scenario.end', forScenario('studioEdit', 'main'))
    );
  },
  measure: (trace) => measureStudioEdit(trace)
};

/** studioEdit's metrics, each named `studioEdit.<step>.<metric>`. */
export function measureStudioEdit(trace: Trace): Collector {
  const m = new Collector();
  for (const step of STUDIO_STEPS) {
    const name = (metric: string) => `studioEdit.${step}.${metric}`;
    const at = (phase: string, proc: 'main' | 'renderer') =>
      trace.first('studioEdit.step', (r) => r.proc === proc && r.attrs?.step === step && r.attrs?.phase === phase);
    const start = m.need(`studioEdit.step ${step} start`, at('start', 'renderer'));
    const end = m.need(`studioEdit.step ${step} end`, at('end', 'renderer'));
    const startMain = m.need(`studioEdit.step ${step} start (main)`, at('start', 'main'));
    const endMain = m.need(`studioEdit.step ${step} end (main)`, at('end', 'main'));
    const req = m.need(
      `edit.requested (${step})`,
      trace.first('edit.requested', inProc('renderer'), start?.t ?? Infinity, end?.t ?? -Infinity)
    );
    const target = typeof req?.attrs?.revision === 'number' ? req.attrs.revision + 1 : NaN;
    const from = req?.t ?? Infinity;
    const until = end?.t ?? -Infinity;
    // The first of each of the studio's steps for the edit's revision or a later one.
    const studio = (mark: string) =>
      trace.first(mark, (r) => r.proc === 'renderer' && typeof r.attrs?.revision === 'number' && r.attrs.revision >= target, from, until);
    const applied = m.need(`controller.apply (${step})`, trace.first('controller.apply', atRevision(target), from));
    const changed = m.need(`session.changed (${step})`, trace.first('session.changed', atRevision(target), from));
    const asked = m.need(`studio.asked (${step})`, studio('studio.asked'));
    const prepareStart = m.need(`studio.prepareStart (${step})`, studio('studio.prepareStart'));
    const prepared = m.need(`studio.prepared (${step})`, studio('studio.prepared'));
    const shown = m.need(`studio.shown (${step})`, studio('studio.shown'));
    m.span(name('apply'), applied);
    m.since(name('changed'), req, changed);
    m.since(name('asked'), req, asked);
    m.since(name('prepareStart'), req, prepareStart);
    m.since(name('prepared'), req, prepared);
    m.since(name('shown'), req, shown);
    // The stretches: the edit to the studio asking, its wait before preparing, preparing, and the frame loading it.
    m.since(name('askedToPrepareStart'), asked, prepareStart);
    m.since(name('prepareStartToPrepared'), prepareStart, prepared);
    m.since(name('preparedToShown'), prepared, shown);
    const shownAt = shown?.t ?? -Infinity;
    const sum = (rs: PerfRecord[]) => rs.reduce((n, r) => n + (r.ms ?? NaN), 0);
    // Everything the main process spent preparing previews until the step ended, so a later one is still counted.
    const prepares = trace.all('componentPreview.prepare', inProc('main'), from, until);
    m.count(name('prepares'), prepares.length);
    m.ms(name('prepareMain'), sum(prepares));
    m.ms(name('generate'), sum(trace.all('componentPreview.generate', inProc('main'), from, until)));
    m.ms(name('write'), sum(trace.all('componentPreview.write', inProc('main'), from, until)));
    m.count(name('previewFiles'), counter(endMain, 'componentPreview.files') - counter(startMain, 'componentPreview.files'));
    m.count(name('previewBytes'), counter(endMain, 'componentPreview.bytes') - counter(startMain, 'componentPreview.bytes'), 'bytes');
    m.count(name('frames'), counter(end, 'studio.frames') - counter(start, 'studio.frames'));
    // The preview server: the files of previews it read for Vite to compile, and its answer for the preview's page.
    m.count(name('modulesLoaded'), trace.all('runtime.previewModuleLoaded', inProc('main'), from, until).length);
    m.count(name('pagesServed'), trace.all('runtime.previewPageAnswered', inProc('main'), from, until).length);
    const pageAsked = trace.first('runtime.previewPageAsked', inProc('main'), from, shownAt);
    m.since(name('pageAnswer'), pageAsked, pageAsked && trace.first('runtime.previewPageAnswered', inProc('main'), pageAsked.t, shownAt));
    // What the frame fetched for the edit (the scenario reads it from the frame once the edit shows).
    for (const k of ['requests', 'previewRequests', 'cachedRequests']) {
      const v = end?.attrs?.[k];
      if (typeof v === 'number') m.count(name(k), v);
      else m.need(`${name(k)} (the frame's fetches)`, undefined);
    }
    m.ms(name('mainStallMax'), stallMax(trace, req, shown));
  }
  return m;
}

// Browse themes from Home. Each launch gets one signed fixture (themes.ts), with no other designs on the machine.
const THEME_COUNTS = [66, 1000, 10_000];

/** Time from the actual click, search input or jump to the first frame with the right count and pictured card in view.
 * Watching in the page includes the layout and picture load but never the test driver's waiting for the next poll. */
const watchDesign = (event: 'click' | 'input' | 'jump', n: number, count: string) => `(() => {
  const start = (at) => {
    function frame() {
      const body = document.querySelector('.themes-body');
      const card = body?.querySelector('.design-grid .design-card[data-design$="design-${n}"]');
      const img = card?.querySelector('.kit-cover img');
      if (img?.complete && img.naturalWidth && body.querySelector('.np-gallery-count')?.textContent === ${JSON.stringify(count)}) {
        const r = img.getBoundingClientRect();
        const pane = body.getBoundingClientRect();
        if (r.width && r.height && r.top >= pane.top && r.bottom <= pane.bottom) {
          globalThis.__perfDesign = performance.now() - at;
          return;
        }
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  };
  globalThis.__perfDesign = null;
  if ('${event}' === 'jump') {
    const pane = document.querySelector('.themes-body');
    start(performance.now());
    pane.scrollTop = pane.scrollHeight;
  } else document.addEventListener('${event}', e => start(e.timeStamp), {capture: true, once: true});
})()`;

export function themesScenario(count: number): Scenario {
  const name = `themes${count}`;
  return {
    name,
    after: 'launch',
    themeCount: count,
    description: `Browse ${count} designs, jump to the last, search for it and clear the search.`,
    async run(ctx) {
      const { win } = ctx;
      const all = `${count} designs`;
      const cards = win.locator('.themes-body .design-grid .design-card');
      const search = win.locator('.themes-body .np-search input');
      const read = async (step: string) => {
        await win.waitForFunction(() => typeof (globalThis as unknown as { __perfDesign: number | null }).__perfDesign === 'number', null, {
          timeout: 60_000
        });
        const ms = await win.evaluate<number>('globalThis.__perfDesign');
        await ctx.mark(`themes.${step}`, { scenario: name, ms, cards: await cards.count() });
      };
      await win.locator('.welcome-design[data-design$="design-1"]').first().waitFor({ timeout: 30_000 });
      const browse = win.locator('.welcome-side').getByRole('button', { name: 'Browse themes', exact: true });
      await ctx.mark('scenario.start', { scenario: name });
      await win.evaluate(watchDesign('click', 1, all));
      await browse.click();
      await read('open');
      expect((await cards.first().locator('strong').innerText()) === 'Café 1', 'Browse themes did not start at the first design');
      await sleep(ctx.settleMs);
      await ctx.mark('themes.rest', { scenario: name, images: await cards.locator('.kit-cover img').count() });
      await win.evaluate(watchDesign('jump', count, all));
      await read('jump');
      const last = `Café ${count}`;
      expect((await cards.last().locator('strong').innerText()) === last, 'the final design is missing at the bottom');
      await search.focus();
      // The compact, visible count omits “designs” for a filtered list.
      await win.evaluate(watchDesign('input', count, `1 of ${count}`));
      await win.keyboard.insertText(THEME_QUERY);
      await read('search');
      expect(
        (await cards.count()) === 1 && (await cards.locator('strong').innerText()) === last,
        'search did not find just the last design'
      );
      await win.evaluate(watchDesign('input', 1, all));
      await search.fill('');
      await read('clear');
      expect((await cards.first().locator('strong').innerText()) === 'Café 1', 'clearing search did not bring back the first design');
      await sleep(ctx.settleMs);
      await ctx.mark('scenario.end', { scenario: name });
      await ctx.waitTrace((t) => !!t.first('scenario.end', forScenario(name, 'renderer')));
    },
    measure(trace) {
      const m = new Collector();
      const mark = (key: string) => m.need(key, trace.first(key, forScenario(name, 'main')));
      const start = mark('scenario.start');
      const rest = mark('themes.rest');
      const end = mark('scenario.end');
      const value = (r: PerfRecord | undefined, key: string) => {
        const n = r?.attrs?.[key];
        if (typeof n === 'number' && Number.isFinite(n)) return n;
        if (r) m.need(`${r.name}.${key}`, undefined);
      };
      for (const step of ['open', 'jump', 'search', 'clear']) {
        const r = mark(`themes.${step}`);
        m.ms(`themes.${step}`, value(r, 'ms'));
        if (step === 'search') continue;
        const cards = value(r, 'cards');
        if (cards !== undefined) m.count(`themes.${step}.cards`, cards);
      }
      const images = value(rest, 'images');
      if (images !== undefined) m.count('themes.open.images', images);
      if (rest && rest.c?.['catalogue.images'] === undefined) m.need('catalogue.images', undefined);
      else if (rest) m.count('themes.open.requests', counter(rest, 'catalogue.images'));
      if (start && end) m.ms('themes.mainStallMax', stallMax(trace, start, end));
      return m;
    }
  };
}

export const SCENARIOS: Scenario[] = [
  launch,
  ...THEME_COUNTS.map(themesScenario),
  open,
  openPage,
  firstShow,
  edit,
  editFullHistory,
  edits,
  keptEdits,
  batch,
  panels,
  panelsInUse,
  layers,
  chat,
  aiEdit,
  ai,
  canvas,
  outlineScroll,
  drag,
  colour,
  inspectorPreview,
  styleLatency,
  insertLatency,
  thumbs,
  exportSite,
  exportAgain,
  publishSite,
  publishAgain,
  publishStatus,
  cmdk,
  pageSwitch,
  posts,
  assets,
  importPhotos,
  importOriginals,
  importHeic,
  history,
  versionsScenario,
  editBranded,
  switchProject,
  create,
  createAgain,
  memory,
  welcome,
  previewImages,
  memoryPanels,
  noWindow,
  reopen,
  quickReopen,
  welcomeReopens,
  memoryBrowse,
  aiMemory,
  sourceSync,
  exportMemory,
  postsImport,
  photoReads,
  keptEditsMemory,
  editingResources,
  studioEdit
];

/**
 * The scenarios to run in one launch for those asked for: each with every one it follows, in the order of SCENARIOS
 * (where a scenario always comes after the one it follows). Scenarios that follow the same one run one after the other,
 * so a later one starts from what the earlier left.
 */
export function chainFor(names: string[]): Scenario[] {
  const byName = new Map(SCENARIOS.map((s) => [s.name, s]));
  const wanted = new Set<string>();
  const memoryAsked = names.filter((n) => byName.get(n)?.memory);
  if (memoryAsked.length && memoryAsked.length !== names.length && names.every((n) => byName.has(n)))
    throw new Error(
      `Memory scenarios (${memoryAsked.join(', ')}) are run on their own: their waits and garbage collections would change the numbers of ${names.filter((n) => !memoryAsked.includes(n)).join(', ')}. Run them in a separate perf:run.`
    );
  if (new Set(memoryAsked).size > 1)
    throw new Error(
      `Memory scenarios (${[...new Set(memoryAsked)].join(', ')}) are run one at a time: each opens the fixture as the warm-up left it, which the one before would have changed. Run each in a perf:run of its own.`
    );
  if (names.length > 1 && names.some((n) => byName.get(n)?.themeCount))
    throw new Error('Run each Browse themes scenario on its own. Its launch has a catalogue of its own.');
  const tours = names.filter((n) => (PANEL_TOURS as readonly string[]).includes(n));
  if (names.includes('thumbs') && tours.length)
    throw new Error(
      `thumbs needs a launch in which no thumbnail was asked for, and ${tours.join(', ')} show${tours.length === 1 ? 's' : ''} Insert, which asks for them. Run thumbs in a separate perf:run.`
    );
  for (const name of names) {
    let s = byName.get(name);
    if (!s) throw new Error(`Unknown scenario "${name}". Scenarios: ${SCENARIOS.map((x) => x.name).join(', ')}.`);
    while (s) {
      wanted.add(s.name);
      s = s.after ? byName.get(s.after) : undefined;
    }
  }
  if (wanted.has('openPage') && wanted.size > 2)
    throw new Error('openPage opens the project from Welcome itself. Run it on its own or with launch.');
  return SCENARIOS.filter((s) => wanted.has(s.name));
}

/** `promise`, or an error naming `what` once `ms` pass first. */
export async function withDeadline<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>(
        (_, reject) => (timer = setTimeout(() => reject(new Error(`${what} did not finish within ${Math.round(ms / 1000)}s`)), ms))
      )
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export interface ChainOutcome {
  scenario: string;
  ok: boolean;
  metrics?: Record<string, Measured>;
  error?: { stage: string; message: string };
  /** The memory readings the scenario took, those before a failure included. */
  memory?: MemoryReading[];
}

/**
 * Run `chain` in one launch. A scenario that did not get the app where the next one starts (its run threw, or its check
 * failed) stops the chain: the ones after it are not run, and say why. One whose trace lacks a mark it measures fails
 * on its own, and the chain goes on, since the app is where the next scenario expects it.
 */
export async function runChain(
  chain: Scenario[],
  ctx: ScenarioContext,
  readTrace: () => Promise<Trace>,
  deadlineMs: number
): Promise<ChainOutcome[]> {
  const out: ChainOutcome[] = [];
  let blocked: { stage: string; message: string } | null = null;
  for (const s of chain) {
    if (blocked) {
      out.push({
        scenario: s.name,
        ok: false,
        error: { stage: blocked.stage, message: `not run: ${blocked.stage} failed (${blocked.message})` }
      });
      continue;
    }
    const from = ctx.memory?.readings.length ?? 0;
    const taken = () => {
      const readings = ctx.memory?.readings.slice(from) ?? [];
      return readings.length ? { memory: readings } : {};
    };
    try {
      await withDeadline(s.run(ctx), s.deadlineMs ?? deadlineMs, s.name);
    } catch (e) {
      blocked = { stage: s.name, message: `${e instanceof PredicateError ? 'predicate: ' : ''}${(e as Error).message.split('\n')[0]}` };
      out.push({ scenario: s.name, ok: false, error: blocked, ...taken() });
      continue;
    }
    const trace = await readTrace();
    if (trace.incomplete) {
      out.push({
        scenario: s.name,
        ok: false,
        error: { stage: s.name, message: 'the trace has a line that could not be read' },
        ...taken()
      });
      continue;
    }
    const m = s.measure(trace, ctx.fixture, ctx.memory?.readings.slice(from) ?? []);
    if (m.missing.length)
      out.push({
        scenario: s.name,
        ok: false,
        error: { stage: s.name, message: `missing from the trace: ${m.missing.join(', ')}` },
        ...taken()
      });
    else out.push({ scenario: s.name, ok: true, metrics: m.metrics, ...taken() });
  }
  return out;
}
