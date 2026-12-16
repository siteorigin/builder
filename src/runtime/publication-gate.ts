/**
 * Holds the preview's hot updates while the editor publishes a batch of files, so the page takes the whole batch as
 * one update (issue #735). Files land one rename at a time, and Vite would otherwise send each its own
 * update: a page could render a new component with the old page around it, or import a file not written yet.
 *
 * While a batch is held, the file watcher's events wait here instead of reaching Vite. Once the batch is released
 * and every file it changed has been reported by the watcher (which lags the rename), the events are handed to Vite
 * together, and what Vite would send the page for each file is gathered and sent as one update per environment.
 * Anything to run after the batch (the revision the editor waits on) runs once that update has gone.
 *
 * Kept apart from the worker so it can be tested without a dev server.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { PREVIEW_RELOAD_WAIT_MS } from '@shared/preview-start';
import { PREVIEW_CLIENT_DIRECTORY } from './preview-ready';

/** The watcher's file events: these wait while a batch is held. */
const FILE_EVENTS = new Set(['add', 'change', 'unlink', 'addDir', 'unlinkDir', 'all']);
/** The events Vite turns into one hot update each. */
const UPDATE_EVENTS = new Set(['add', 'change', 'unlink']);

export const GATE_LIMITS = {
  /** A hold the editor never releases (it stopped part way) ends on its own after this. */
  holdMs: 60000,
  /** How long a released batch waits for the watcher to report files it has not reported yet (then they are reported for it). */
  settleMs: 1000,
  /** How long the updates of a batch's files are gathered before the page is reloaded instead. */
  collectMs: 3000,
  /** How often a new hold looks again whether the batch before it has reached the page. */
  pollMs: 10,
  /** How long the watcher's own report of a file the gate reported for it at release is taken for a repeat. */
  lateMs: 10000,
  /** A released file larger than this is left for the watcher to report: the gate would read it whole to know it again. */
  readBytes: 1 << 20
};

type Emit = (event: string | symbol, ...args: unknown[]) => boolean;
/** What the gate reads of chokidar's watcher (Vite's): the entries of each folder it watches, by absolute path. */
type Watched = { _watched?: Map<string, { has(item: string): boolean }> };
type Send = (...args: unknown[]) => void;
type Payload = { type?: unknown; updates?: unknown; path?: unknown; triggeredBy?: unknown };
type Update = { type: string; path: string; acceptedPath: string; timestamp: number; isWithinCircularImport?: boolean };

/** What the gate uses of a Vite dev server. */
export type GateServer = {
  watcher: { emit: Emit } & Watched;
  environments: Record<string, { hot: { send: Send } } | undefined>;
  ws: { clients: ReadonlySet<object> };
};
type Hmr = (environment: never) => Promise<void>;

/** A reload of whatever page is open: what a batch the gate could not gather whole is shown with. */
const RELOAD = { type: 'full-reload', path: '*' };
const wholeReload = (path: unknown) => typeof path !== 'string' || !path.endsWith('.html');

/**
 * Many sends of one environment as few as say the same: every update in one message (the page then applies them
 * together), and anything else after, in order. A reload of every page (or of a module runner's entries) stands in
 * for everything; a reload of one HTML page applies only on that page, so it goes beside the updates, never in place
 * of them.
 */
export function mergeHotPayloads(sent: unknown[][]): unknown[][] {
  const payload = (args: unknown[]): Payload | null =>
    args.length === 1 && args[0] && typeof args[0] === 'object' ? (args[0] as Payload) : null;
  const reloads = sent.filter((args) => payload(args)?.type === 'full-reload');
  const whole = reloads.filter((args) => wholeReload(payload(args)!.path));
  if (whole.length) {
    const first = payload(whole[0])!;
    // Reloaded for files of its own, a runner goes over every entry again.
    const by = new Set(whole.map((args) => payload(args)!.triggeredBy));
    const { triggeredBy: _, ...rest } = first;
    return [[{ ...rest, path: '*', ...(by.size === 1 && first.triggeredBy !== undefined ? { triggeredBy: first.triggeredBy } : {}) }]];
  }
  // The same module updated for two files of the batch is fetched once, at the later timestamp.
  const updates = new Map<string, Update>();
  for (const args of sent) {
    const p = payload(args);
    if (p?.type !== 'update' || !Array.isArray(p.updates)) continue;
    for (const u of p.updates as Update[]) {
      const key = JSON.stringify([u.type, u.path, u.acceptedPath]);
      const was = updates.get(key);
      const circular = !!was?.isWithinCircularImport || !!u.isWithinCircularImport;
      const kept = !was || u.timestamp > was.timestamp ? u : was;
      updates.set(key, circular ? { ...kept, isWithinCircularImport: true } : kept);
    }
  }
  const seenReloads = new Set<string>();
  const rest = sent.filter((args) => {
    const p = payload(args);
    if (p?.type === 'update') return false;
    if (p?.type !== 'full-reload') return true;
    const key = String(p.path);
    return !seenReloads.has(key) && !!seenReloads.add(key);
  });
  return [...(updates.size ? [[{ type: 'update', updates: [...updates.values()] }]] : []), ...rest];
}

/**
 * The gate's counters for the benchmark (scripts/perf/README.md): the watcher's file events, those of the editor's own
 * temporary files, what a released batch had to wait for or fall back to, and what the pages were sent. Only when marks
 * are on; then the worker hands them to the main process.
 */
export type GateCount = (
  name: 'watchEvents' | 'tmpEvents' | 'settleTimeouts' | 'collectTimeouts' | 'updates' | 'fullReloads',
  by?: number
) => void;
/** The temporary files atomicWrite (src/main/project/fsutil.ts) writes beside the file it replaces. */
// Count the publisher's private names as well as ordinary atomic writes, even if a watch filter misses them.
const TEMP_FILE = /[\\/]\.(?:so-[0-9a-f]{16}-)?[0-9a-f]{12}\.tmp$/;

/** The gate's timing marks for the benchmark: a batch's events handed to Vite, and its update sent to the pages. */
export type GateMark = (name: 'runtime.gateHanded' | 'runtime.gateSent') => void;

export function createPublicationGate(opts: { root: string; ignored: (path: string) => boolean; count?: GateCount; mark?: GateMark }) {
  const count: GateCount = opts.count ?? (() => {});
  const mark: GateMark = opts.mark ?? (() => {});
  const holds = new Map<string, ReturnType<typeof setTimeout>>();
  /** Releases that arrived before their hold (the editor stopped waiting for it): that hold is never opened. */
  const releasedEarly = new Set<string>();
  /** Watcher events waiting while a batch is held or settling, in the order the watcher sent them. */
  let buffer: Array<[string | symbol, ...unknown[]]> = [];
  /** Paths the waiting events name. */
  const seen = new Set<string>();
  /** The last of the waiting events for each path (add, change or unlink). */
  const lastEvent = new Map<string, string>();
  /** Files a released batch changed that the watcher has not reported yet. */
  const expected = new Set<string>();
  /**
   * Files a release handed to Vite (see release), with what the watcher reports of them (`change` or `unlink`), what they
   * held then and until when: the watcher's own report of the same file, a moment later, is a repeat while the file
   * still holds the same bytes (or is still gone).
   */
  const reported = new Map<string, { event: 'change' | 'unlink'; content: string; until: number }>();
  const root = opts.root.split(sep).join('/').replace(/\/$/, '');
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * The waiting events may not be a whole batch: a hold ran out with the batch maybe still landing. The page is then
   * reloaded once they are handed over, rather than shown part of a batch.
   */
  let partial = false;
  /** Updates of files Vite was already working on when a batch was held: they go with that batch. */
  let waiting: Array<() => void> = [];
  /**
   * While the updates of handed-over events are gathered: how many of them are still on their way, the updates that
   * have arrived (theirs, and any other file's that arrives meanwhile), the holds they cover (every hold opened before
   * they were handed over), and whether the page is reloaded instead.
   */
  type Collecting = { due: number; ready: Array<() => void>; timer: ReturnType<typeof setTimeout>; covers: number; reload: boolean };
  let collecting: Collecting | null = null;
  /**
   * Which handing-over an update comes from: Vite works on each file asynchronously from the watcher's event, so the
   * event is handed over inside this context, and the file's update finds it there. An update Vite was already
   * working on when the batch was handed over, or one for a file the watcher reports meanwhile, is not one of them.
   */
  const handedOver = new AsyncLocalStorage<Collecting>();
  /** Holds opened so far, and how many of the first of them have reached the page. */
  let opened = 0;
  let delivered = 0;
  /** What waits for the holds opened before it to reach the page, in order. */
  const after: Array<{ fn: () => void; holds: number }> = [];
  /**
   * The batches whose revision has been sent to the pages, and the latest a page has said it shows. Counted apart from
   * the project's revision, which a restored file is sent again under.
   */
  let sentBatch = 0;
  let appliedBatch = 0;
  // Vite schedules a full reload. The outgoing page can acknowledge the revision, then the socket count
  // briefly drops to zero. Neither means the new page has finished loading its scripts against its HTML.
  let loadingPage: { since: number; session?: string; outgoing?: WeakSet<object>; recovering?: boolean } | null = null;
  let server: GateServer | null = null;
  // The editor's hidden measuring frames share the server. Only the canvas can acknowledge a save.
  const canvases = new WeakSet<object>();
  const canvasOpen = () => !!server && [...server.ws.clients].some((client) => canvases.has(client));
  let emit: Emit | null = null;

  /**
   * A batch is held, released and waiting for files the watcher has not reported, or waiting for the batch before it
   * to reach the page: the watcher's events wait, in order, behind it.
   */
  const closed = () => holds.size > 0 || settleTimer !== null || buffer.length > 0;
  /** Nothing held, gathered or waiting to be sent. */
  const idle = () => !closed() && !collecting && !waiting.length && delivered >= opened && !after.length;

  function runAfter() {
    while (after.length && after[0].holds <= delivered) {
      try {
        after.shift()!.fn();
      } catch {
        // One failure never keeps the rest back.
      }
    }
  }

  /**
   * Run the updates Vite made of a batch's files with each environment's sends caught, then send them as one update
   * per environment, or have the page load the whole batch from disk when `reload`.
   */
  function sendReady(ready: Array<() => void>, reload: boolean) {
    const envs = Object.entries(server?.environments ?? {}).filter((e): e is [string, { hot: { send: Send } }] => !!e[1]?.hot);
    const sent = new Map<object, unknown[][]>();
    const sends = envs.map(([, env]) => {
      const own = env.hot.send;
      sent.set(env, []);
      env.hot.send = (...args: unknown[]) => void sent.get(env)!.push(args);
      return own;
    });
    try {
      for (const run of ready) run();
    } finally {
      envs.forEach(([, env], i) => (env.hot.send = sends[i]));
    }
    envs.forEach(([name, env], i) => {
      // Part of a batch is never applied to the page: it loads the whole batch from disk instead.
      const payloads = reload && name === 'client' ? [[RELOAD]] : mergeHotPayloads(sent.get(env)!);
      for (const args of payloads) {
        try {
          sends[i].apply(env.hot, args);
        } catch {
          // A page that cannot be told keeps what it shows.
        }
      }
    });
  }

  /** Every file of the released batches has been reported (or waited for long enough): hand the events to Vite. */
  function settle() {
    if (settleTimer) clearTimeout(settleTimer);
    settleTimer = null;
    // One batch's updates at a time: the next waits for the page to get this one, and a batch held meanwhile joins.
    if (collecting || holds.size) return;
    mark('runtime.gateHanded');
    const events = buffer;
    buffer = [];
    // A file the watcher has not reported (a change it dropped as a repeat of one just before, say) is reported
    // here, so Vite reads it again with the rest of the batch; it saying so later only repeats an update. One that is
    // there is reported changed (Vite drops what it made of it) and added (Vite retries what failed to import it).
    for (const abs of expected) {
      for (const event of existsSync(abs) ? ['change', 'add'] : ['unlink']) events.push([event, abs], ['all', event, abs]);
    }
    expected.clear();
    seen.clear();
    lastEvent.clear();
    const reload = partial;
    partial = false;
    const due = events.filter(([event]) => typeof event === 'string' && UPDATE_EVENTS.has(event)).length;
    if (!due || !emit || !server) {
      if (emit) for (const args of events) emit(...args);
      mark('runtime.gateSent');
      if (waiting.length || reload) sendReady(waiting.splice(0), reload);
      delivered = opened;
      return runAfter();
    }
    const c: Collecting = {
      due,
      ready: waiting.splice(0),
      timer: setTimeout(() => (count('collectTimeouts'), (c.reload = true), sendUpdates()), GATE_LIMITS.collectMs),
      covers: opened,
      reload
    };
    collecting = c;
    for (const args of events) {
      const event = args[0];
      if (typeof event === 'string' && UPDATE_EVENTS.has(event)) handedOver.run(c, () => emit!(...args));
      else emit(...args);
    }
  }

  function maybeSettle() {
    if (holds.size) return;
    if (!expected.size) return settle();
    settleTimer ??= setTimeout(() => (count('settleTimeouts'), settle()), GATE_LIMITS.settleMs);
  }

  /** Send what Vite made of the batch's files as one update per environment, then what waited for it. */
  function sendUpdates() {
    const c = collecting;
    if (!c) return;
    clearTimeout(c.timer);
    collecting = null;
    // A batch held meanwhile is landing: sent now, the page could fetch its files part way. This one goes with it.
    if (holds.size) {
      waiting.push(...c.ready);
      if (c.reload) partial = true;
      return;
    }
    mark('runtime.gateSent');
    sendReady(c.ready, c.reload);
    delivered = Math.max(delivered, c.covers);
    runAfter();
    // Events held for the next batch while this one was gathered, or a batch released with nothing to hand over.
    if (!holds.size) maybeSettle();
  }

  /**
   * What `abs` holds, to tell the watcher's late report of a file from a later change to it: the file it is (a file put
   * in its place is another, whatever it holds) and a hash of its bytes, `missing` when it is not there, or null when that cannot be told cheaply (it cannot be read, is not a file, or is
   * larger than GATE_LIMITS.readBytes): such a file is left to the watcher.
   */
  function contentOf(abs: string): string | null {
    try {
      const st = statSync(abs);
      if (!st.isFile() || st.size > GATE_LIMITS.readBytes) return null;
      return `${st.ino}:${createHash('sha256').update(readFileSync(abs)).digest('hex')}`;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : null;
    }
  }

  /**
   * Whether the watcher already knows `abs` as a file of a folder it watches: its change (or removal) is then reported as
   * the watcher would report it. A file it does not know yet is new to it, and waits for the watcher (see release).
   */
  function known(abs: string): boolean {
    try {
      return server?.watcher._watched?.get(dirname(abs))?.has(basename(abs)) === true;
    } catch {
      return false;
    }
  }

  function release(id: string, files: string[]) {
    const timer = holds.get(id);
    if (timer === undefined) {
      releasedEarly.add(id);
      if (releasedEarly.size > 100) releasedEarly.delete(releasedEarly.values().next().value!);
      return;
    }
    clearTimeout(timer);
    holds.delete(id);
    const now = Date.now();
    for (const [abs, r] of reported) if (r.until <= now) reported.delete(abs);
    for (const rel of files) {
      if (typeof rel !== 'string' || !rel) continue;
      const abs = join(opts.root, ...rel.split('/'));
      if (opts.ignored(abs)) continue;
      // The editor says which files it changed: one the watcher knows is reported for it now, as it would report it,
      // rather than waited for (the watcher tells of a change some tens of milliseconds after it, or never). A file new
      // to it waits for its report, as an added file is told apart only by the watcher (and an added route file has
      // SvelteKit read every route again); so does one whose bytes cannot be told cheaply.
      const already = seen.has(abs);
      const content = known(abs) ? contentOf(abs) : null;
      if (content === null) {
        if (!already) expected.add(abs);
        continue;
      }
      const event = content === 'missing' ? 'unlink' : 'change';
      // Reported here unless the watcher already told of it as it now is: a change it told of during the hold, of a file
      // the save then removed, is followed by the removal (and a removal by the file made again).
      const told = lastEvent.get(abs);
      if (!already || (told !== undefined && (told === 'unlink') !== (event === 'unlink'))) {
        buffer.push([event, abs], ['all', event, abs]);
        seen.add(abs);
        lastEvent.set(abs, event);
      }
      // Whether reported here or by the watcher during the hold, its report of this very change, when it comes (later
      // than one it made during the hold, perhaps of the save before), is a repeat.
      reported.set(abs, { event, content, until: now + GATE_LIMITS.lateMs });
    }
    maybeSettle();
  }

  /**
   * The watcher's report of a file a release handed to Vite, as the same event, with the file holding the same bytes as
   * then (or still gone): Vite would only work it out again. Anything else (an added file the release took for a change,
   * other bytes since, or long since) is news.
   */
  function repeat(event: string, path: unknown): boolean {
    if (typeof path !== 'string') return false;
    const abs = sep === '\\' ? path.replaceAll('/', sep) : path;
    const r = reported.get(abs);
    if (!r) return false;
    if (r.until > Date.now() && event === r.event && contentOf(abs) === r.content) return true;
    reported.delete(abs);
    return false;
  }

  return {
    /**
     * The watcher can report SvelteKit's startup writes after the first page has loaded, reloading it mid-click.
     * Count Vite's first read of each generated route module before the first edit as its report. A rewrite that
     * gives a route number to a different page is news, even if Vite reads the new file before the event arrives.
     */
    primeClientModule(id: string) {
      if (opened || !id.startsWith(root)) return;
      const rel = id.slice(root.length).split('?')[0];
      if (rel.startsWith(PREVIEW_CLIENT_DIRECTORY)) {
        if (!/^(?:app|matchers|nodes\/\d+)\.js$/.test(rel.slice(PREVIEW_CLIENT_DIRECTORY.length))) return;
      } else if (!/^\/src\/routes\/(?:[^/]+\/)*\+(?:layout|page)\.js$/.test(rel) || rel.includes('/../')) return;
      const abs = join(opts.root, rel);
      if (reported.has(abs)) return;
      const content = contentOf(abs);
      if (content && content !== 'missing') reported.set(abs, { event: 'change', content, until: Date.now() + GATE_LIMITS.lateMs });
    },

    /** Vite's `server.hotUpdateEnvironments`: holds each file's update while a batch's updates are gathered. */
    hotUpdateEnvironments(viteServer: unknown, hmr: Hmr): Promise<void> {
      const all = () =>
        Promise.all(Object.values((viteServer as GateServer).environments).map((env) => hmr(env as never))).then(() => undefined);
      const c = collecting;
      if (!c && !closed()) return all();
      return new Promise<void>((resolve, reject) => {
        // Vite's hmr() sends synchronously when called, so every file's update is sent inside sendReady.
        const run = () => void all().then(resolve, reject);
        // Worked on since before a batch was held: sent now, the page could fetch files the batch is replacing.
        if (!c) return void waiting.push(run);
        c.ready.push(run);
        if (handedOver.getStore() === c && --c.due <= 0) sendUpdates();
      });
    },

    /** Take the server's watcher events through the gate. */
    attach(s: GateServer) {
      server = s;
      const own = s.watcher.emit.bind(s.watcher) as Emit;
      emit = own;
      // What the page is sent, however it is sent (through the gate or past it).
      const client = s.environments.client?.hot;
      if (client) {
        const send = client.send;
        client.send = (...args: unknown[]) => {
          const payload = args[0] as Payload | null;
          if (payload?.type === 'update') count('updates');
          else if (payload?.type === 'full-reload') {
            count('fullReloads');
            if (wholeReload(payload.path) && (loadingPage || canvasOpen())) {
              const now = Date.now();
              // A reload goes to every frame. A handoff in progress still needs its particular new one.
              if (!loadingPage || now - loadingPage.since >= PREVIEW_RELOAD_WAIT_MS) loadingPage = { since: now };
              // A second reload can reach the page just before it installs its bridge. Only a fresh
              // connection can answer for the next document, even though the frame name stays the same.
              loadingPage.outgoing = new WeakSet(s.ws.clients);
            }
          }
          return send.apply(client, args);
        };
      }
      s.watcher.emit = (event: string | symbol, ...args: unknown[]) => {
        if (typeof event === 'string' && UPDATE_EVENTS.has(event)) {
          count('watchEvents');
          if (typeof args[0] === 'string' && TEMP_FILE.test(args[0])) count('tmpEvents');
        }
        // Already reported at its release: Vite never works on the same change twice.
        if (
          typeof event === 'string' &&
          (UPDATE_EVENTS.has(event)
            ? repeat(event, args[0])
            : event === 'all' && typeof args[0] === 'string' && UPDATE_EVENTS.has(args[0]) && repeat(args[0], args[1]))
        )
          return true;
        if (typeof event === 'string' && FILE_EVENTS.has(event) && closed()) {
          buffer.push([event, ...args]);
          // 'all' names the event first, then the path.
          const path = event === 'all' ? args[1] : args[0];
          if (typeof path === 'string') {
            seen.add(path);
            if (UPDATE_EVENTS.has(event)) lastEvent.set(path, event);
            if (expected.delete(path) && !expected.size) maybeSettle();
          }
          return true;
        }
        // A file a plugin reports while working on one handed over (a dependency it read): its update is due too.
        const c = collecting;
        if (c && typeof event === 'string' && UPDATE_EVENTS.has(event) && handedOver.getStore() === c) c.due++;
        return own(event, ...args);
      };
    },

    /** A change of `path` reported next is news, though its bytes are those a release reported (worker.ts shopView). */
    news(path: string) {
      reported.delete(path);
    },

    /** Hold the watcher's events until `release(id)`; a hold never released ends after GATE_LIMITS.holdMs. */
    hold(id: string) {
      if (holds.has(id) || releasedEarly.delete(id)) return;
      // The wait for a replacement page ran out. It may still import the files we are about to replace,
      // so restart it from this batch's HTML rather than sending an update for a page that never mounted.
      if (loadingPage) {
        partial = true;
        // A slow page may have connected to Vite but not installed the bridge yet. Give the replacement
        // one chance to load before the following edit. A failed startup must not delay every save.
        loadingPage = !loadingPage.recovering && server?.ws.clients.size ? { since: Date.now(), recovering: true } : null;
      }
      opened++;
      holds.set(
        id,
        setTimeout(() => {
          // Ran out with the batch maybe still landing: what it holds is not a whole batch.
          partial = true;
          release(id, []);
        }, GATE_LIMITS.holdMs)
      );
    },

    /** The batch is on disk: `files` (project-relative, `/`-separated) are the ones it wrote, removed or touched. */
    release,

    /** Run `fn` once every batch held so far has reached the page, or now when they all have. */
    afterBatch(fn: () => void) {
      after.push({ fn, holds: opened });
      runAfter();
    },

    /**
     * Send a revision to the pages with `send`, once every batch held so far has reached them. `send` is given the
     * batch's number, which a page hands back to `applied` once it shows the batch.
     */
    revision(send: (batch: number) => void) {
      this.afterBatch(() => send(++sentBatch));
    },

    /** A page says it shows `batch`. */
    applied(batch: number) {
      if (Number.isSafeInteger(batch) && batch <= sentBatch) appliedBatch = Math.max(appliedBatch, batch);
    },

    /** A page switch can leave the old page on screen until the new one has loaded. */
    opening(session: string) {
      loadingPage = { session, since: Date.now() };
    },

    /** The new canvas document has hydrated and installed its bridge. */
    loaded(session: string, client: object) {
      if (loadingPage?.outgoing?.has(client)) return;
      canvases.add(client);
      if (!loadingPage?.session || loadingPage.session === session) loadingPage = null;
    },

    /**
     * True once the previous batch is on screen (or no page is open). A full reload needs the new bridge even
     * when the old one answered. Its extra wait expires once, so a broken page never holds up later saves.
     */
    caughtUp(capMs: number): Promise<boolean> {
      const start = Date.now();
      return new Promise<boolean>((resolve) => {
        const look = () => {
          const reloadEnd = loadingPage ? Math.min(start, loadingPage.since) + PREVIEW_RELOAD_WAIT_MS : 0;
          const loading = reloadEnd > start;
          if (!loading && idle() && (appliedBatch >= sentBatch || !canvasOpen())) return resolve(true);
          if (Date.now() >= (loading ? reloadEnd : start + capMs)) return resolve(false);
          setTimeout(look, GATE_LIMITS.pollMs);
        };
        look();
      });
    },

    /** Nothing held, gathered or waiting to be sent: no save is on its way to the pages. */
    idle,

    /** Let everything through: the server is stopping. */
    close() {
      for (const timer of holds.values()) clearTimeout(timer);
      holds.clear();
      expected.clear();
      reported.clear();
      lastEvent.clear();
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = null;
      if (collecting) sendUpdates();
      const events = buffer;
      buffer = [];
      if (emit) for (const args of events) emit(...args);
      if (waiting.length) sendReady(waiting.splice(0), false);
      delivered = opened;
      runAfter();
    }
  };
}

export type PublicationGate = ReturnType<typeof createPublicationGate>;
