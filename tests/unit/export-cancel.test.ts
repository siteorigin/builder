/**
 * A long website export can be called off by its author (#1891), and says which stage it has reached as it goes:
 * preparing, building, checking the built files, opening each page in a browser, putting the files together, saving.
 * Called off at any stage before its files move into place, it stops there (the build's worker and the pages' browser
 * checks included), delivers nothing, records nothing, and leaves what was delivered before exactly as it was. Called
 * off once the files are moving into place, it is too late: the export is delivered as it would have been.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({
  userData: '',
  /** The folder the folder chooser answers with, once `chooser` lets it (null: it is dismissed); how often it opened. */
  chosen: null as string | null,
  choosers: 0,
  chooser: null as null | (() => Promise<void>),
  /** Each build's signal, as the controller gave it. */
  signals: [] as Array<AbortSignal | undefined>,
  /** Holds a build until the test lets it go; a build called off meanwhile ends as the real one does. */
  duringBuild: null as null | ((signal?: AbortSignal) => Promise<void>)
}));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {
    showOpenDialog: async () => {
      env.choosers++;
      await env.chooser?.();
      return env.chosen ? { canceled: false, filePaths: [env.chosen] } : { canceled: true, filePaths: [] };
    },
    showSaveDialog: async () => ({ canceled: true })
  },
  utilityProcess: { fork: () => undefined }
}));

const filesIn = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => relative(dir, join(e.parentPath, e.name)).split('\\').join('/'))
        .sort()
    : [];

// The website build without SvelteKit, as in export-page-check-browser.test.ts: each page module becomes the HTML file a static
// host serves at its address. A build called off ends at once, as the real worker is stopped (runtime.test.ts).
vi.mock('../../src/main/runtime/manager', async (original) => ({
  ...(await original<typeof import('../../src/main/runtime/manager')>()),
  dependenciesReady: async () => true,
  buildProject: async (dir: string, signal?: AbortSignal) => {
    env.signals.push(signal);
    await env.duringBuild?.(signal);
    if (signal?.aborted) return { ok: false, cancelled: true, error: 'The build was called off.', logs: [], exited: true };
    const out = join(dir, 'build');
    if (existsSync(join(dir, 'static'))) cpSync(join(dir, 'static'), out, { recursive: true });
    for (const f of filesIn(join(dir, 'src/routes')).filter((f) => f.endsWith('+page.svelte'))) {
      const html = dirname(f).endsWith('.html') ? join(out, dirname(f)) : join(out, dirname(f), 'index.html');
      mkdirSync(dirname(html), { recursive: true });
      writeFileSync(
        html,
        `<!doctype html><html><head><meta charset="utf-8"></head><body><main id="main"><p>Built</p></main></body></html>`
      );
    }
    return { ok: true, logs: [], exited: true };
  }
}));
vi.mock('../../src/main/runtime/stage', async (original) => ({
  ...(await original<typeof import('../../src/main/runtime/stage')>()),
  KeptTools: class {
    take = async () => ({ keep: async () => undefined });
  }
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { reviewPages } = await import('@shared/review-edition');
const { publishedState } = await import('@engine/published-state');
const { zipDirectory } = await import('../../src/main/zip');
const { cleanBuiltSite, publishFolder } = await import('../../src/main/export');
type PageCheck = import('../../src/main/page-check').PageCheck;
type ExportProgress = import('@shared/api').ExportProgress;

const CANCELLED = {
  ok: false,
  cancelled: true,
  message: 'Website export canceled. Nothing was saved, and earlier exports are unchanged.',
  warnings: []
};

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-export-cancel-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
  env.chosen = null;
  env.choosers = 0;
  env.chooser = null;
  env.signals = [];
  env.duringBuild = null;
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const stagingLeft = () =>
  existsSync(join(env.userData, 'build-staging'))
    ? readdirSync(join(env.userData, 'build-staging')).filter((n) => n.startsWith('export-'))
    : [];

/** A business site with a few more pages, open in a controller whose pages are checked by `check`; its stages are kept. */
async function site(check: (url: string, signal: AbortSignal) => Promise<PageCheck> = async () => ({ status: 'working' })) {
  const dir = temp('project');
  let state = createStarterState('business', 'Harbour Lane', false);
  for (const [i, title] of ['Services', 'Team', 'Prices'].entries())
    state = applyOperations(state, [{ type: 'page.create', pageId: `pg_extra${i}`, title }]).state;
  await (await ProjectSession.create(dir, state)).close();
  const c = new Controller(() => null);
  const stages: ExportProgress[] = [];
  c.send = (channel: string, payload?: unknown) => void (channel === 'export:progress' && stages.push(payload as ExportProgress));
  partOf(c, 'runtime').startRuntime = async () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  const asked: string[] = [];
  c.pageCheck = (url, signal) => (asked.push(url), check(url, signal));
  const session = (c as unknown as { session: InstanceType<typeof ProjectSession> }).session;
  // The opening saves its Starting version on its own: what an export lists is looked at once it is there.
  await vi.waitFor(() => expect(session.versionsInfo().list.map((v) => v.name)).toEqual(['Starting version']));
  return { c, dir, stages, asked, session, pages: reviewPages(publishedState(c.snapshot()!.state)).length };
}

/**
 * Hold the project's ownership check once `atCommit()` holds (the new files are written beside where they go, and
 * this is the last look before they move there): `reached` settles as it is held, and `release` lets it go on.
 */
function holdOwnership(session: InstanceType<typeof ProjectSession>, atCommit: () => boolean) {
  const owner = session.stillOwner.bind(session);
  const hold = { reached: Promise.resolve(), release: () => undefined as void };
  const arm = () => {
    let reached!: () => void;
    hold.reached = new Promise<void>((r) => (reached = r));
    let armed = true;
    vi.spyOn(session, 'stillOwner').mockImplementation(async () => {
      if (armed && atCommit()) {
        armed = false;
        reached();
        await new Promise<void>((r) => (hold.release = r));
      }
      return owner();
    });
  };
  return { hold, arm };
}

/**
 * What the project has said it delivered: its recent exports, revision, performance report, record of published
 * addresses and Saved versions (an export's milestone is listed only once it is delivered, as for any that fails).
 */
const delivered = (c: InstanceType<typeof Controller>, dir: string) => ({
  recent: c.snapshot()!.recentExports,
  revision: c.snapshot()!.revision,
  performance: c.snapshot()!.performance,
  published: existsSync(join(dir, 'siteorigin/published.json')) ? readFileSync(join(dir, 'siteorigin/published.json'), 'utf8') : null,
  versions: (c as unknown as { session: InstanceType<typeof ProjectSession> }).session.versionsInfo().list.map((v) => v.name)
});

describe('calling a website export off (#1891)', () => {
  it('fills a free browser slot while the first page is still starting and reports checks in page order', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let starts = 0;
    let active = 0;
    let peak = 0;
    const { c, pages, stages } = await site(async () => {
      const index = starts++;
      peak = Math.max(peak, ++active);
      // Only the second slot is free to work through the remaining pages.
      if (index === 0 || index === 2) await held;
      else await Promise.resolve();
      active--;
      return { status: 'unchecked', detail: `check ${index}` };
    });
    expect(pages).toBeGreaterThan(3);
    const exporting = c.buildStaticTo(join(temp('out'), 'site'), 'folder', undefined, 'run-slots');
    try {
      await vi.waitFor(() => expect(starts).toBe(pages), { timeout: 5000 });
      expect(active).toBe(2);
      expect(stages.at(-1)).toMatchObject({ phase: 'browser', done: pages - 2, total: pages });
    } finally {
      release();
      await exporting;
    }
    const result = await exporting;
    expect(result.ok && result.browserCheck?.unchecked.map((p) => p.detail)).toEqual(Array.from({ length: pages }, (_, i) => `check ${i}`));
    expect(peak).toBe(3);
    expect(active).toBe(0);
  });

  it('stops while its pages are being opened, ending the checks under way, and delivers and records nothing; the same export goes through when asked again', async () => {
    let first!: () => void;
    const opened = new Promise<void>((r) => (first = r));
    const ended: string[] = [];
    let held = false;
    const { c, dir, stages, asked, pages } = await site((url, signal) => {
      // The first page opens; the rest are held until called off.
      if (!held) return ((held = true), Promise.resolve({ status: 'working' }));
      first();
      return new Promise<PageCheck>((resolve) =>
        signal.addEventListener('abort', () => (ended.push(url), resolve({ status: 'unchecked', detail: 'The check was stopped.' })), {
          once: true
        })
      );
    });
    const before = delivered(c, dir);
    const dest = join(temp('out'), 'site');
    const exporting = c.buildStaticTo(dest, 'folder', undefined, 'run-1');
    await opened;
    // Another export's ID calls nothing off.
    c.stopExport('run-0');
    c.stopExport('');
    c.stopExport(42);
    await vi.waitFor(() => expect(stages.at(-1)).toEqual({ id: 'run-1', phase: 'browser', done: 1, total: pages }));
    c.stopExport('run-1');
    expect(await exporting).toEqual(CANCELLED);
    // Every check under way was called off rather than waited for, none began after, and the build's server is gone.
    expect(ended.length).toBe(asked.length - 1);
    expect(asked.length).toBeLessThan(pages);
    await expect(fetch(asked[0])).rejects.toThrow();
    // It said each stage it reached, in order, and nothing once called off.
    expect(stages.map((s) => s.phase)).toEqual(['prepare', 'build', 'verify', 'browser', 'browser']);
    expect(stages.every((s) => s.id === 'run-1')).toBe(true);
    expect(stages.slice(3)).toEqual([
      { id: 'run-1', phase: 'browser', done: 0, total: pages },
      { id: 'run-1', phase: 'browser', done: 1, total: pages }
    ]);
    // Nothing delivered, recorded or left behind.
    expect(existsSync(dest)).toBe(false);
    expect(readdirSync(dirname(dest))).toEqual([]);
    expect(delivered(c, dir)).toEqual(before);
    expect(stagingLeft()).toEqual([]);
    // Asked again, the same export goes through, and its stop now does nothing.
    held = false;
    c.pageCheck = async () => ({ status: 'working' });
    stages.splice(0);
    const again = await c.buildStaticTo(dest, 'folder', undefined, 'run-2');
    expect(again).toMatchObject({ ok: true, path: dest });
    c.stopExport('run-2');
    expect(existsSync(join(dest, 'index.html'))).toBe(true);
    expect(c.snapshot()!.recentExports.map((e) => e.path)).toEqual([dest]);
    expect(stages.map((s) => s.phase)).toEqual([
      'prepare',
      'build',
      'verify',
      'browser',
      ...Array(pages).fill('browser'),
      'package',
      'save'
    ]);
  });

  it('stops the build itself, ending its worker, rather than waiting for it to finish', async () => {
    const { c, dir, stages } = await site();
    const before = delivered(c, dir);
    let building!: () => void;
    const started = new Promise<void>((r) => (building = r));
    env.duringBuild = (signal) =>
      new Promise<void>((resolve) => {
        building();
        signal?.addEventListener('abort', () => resolve(), { once: true });
      });
    const dest = join(temp('out'), 'site.zip');
    const exporting = c.buildStaticTo(dest, 'zip', undefined, 'zip-1');
    await started;
    expect(stages.at(-1)).toEqual({ id: 'zip-1', phase: 'build' });
    c.stopExport('zip-1');
    expect(await exporting).toEqual(CANCELLED);
    expect(env.signals[0]?.aborted).toBe(true);
    expect(stages.map((s) => s.phase)).toEqual(['prepare', 'build']);
    expect(readdirSync(dirname(dest))).toEqual([]);
    expect(delivered(c, dir)).toEqual(before);
    expect(stagingLeft()).toEqual([]);
  });

  it('keeps an existing ZIP file byte for byte when called off as the new one is about to replace it', async () => {
    const { c, dir, session } = await site();
    const out = temp('out');
    const dest = join(out, 'site.zip');
    writeFileSync(dest, 'the export delivered before');
    const before = delivered(c, dir);
    // The new ZIP is written in full beside it; the project's ownership is then looked at, and held there.
    const { hold, arm } = holdOwnership(session, () => readdirSync(out).some((n) => n.endsWith('.tmp')));
    arm();
    const exporting = c.buildStaticTo(dest, 'zip', undefined, 'zip-2');
    await hold.reached;
    c.stopExport('zip-2');
    hold.release();
    expect(await exporting).toEqual(CANCELLED);
    expect(readFileSync(dest, 'utf8')).toBe('the export delivered before');
    expect(readdirSync(out)).toEqual(['site.zip']);
    expect(delivered(c, dir)).toEqual(before);
  });

  it('removes the folder it claimed when called off just before moving into it, leaving anything someone else put there', async () => {
    const { c, dir, session } = await site();
    const out = temp('out');
    const dest = join(out, 'site');
    // The folder is claimed and the new files are beside it; the project's ownership is then looked at, and held there.
    const { hold, arm } = holdOwnership(session, () => existsSync(dest));
    arm();
    const before = delivered(c, dir);
    const first = c.buildStaticTo(dest, 'folder', undefined, 'folder-1');
    await hold.reached;
    c.stopExport('folder-1');
    hold.release();
    expect(await first).toEqual(CANCELLED);
    expect(readdirSync(out)).toEqual([]);
    expect(delivered(c, dir)).toEqual(before);
    // Again, with a file someone put in the claimed folder meanwhile: it is never removed.
    arm();
    const second = c.buildStaticTo(dest, 'folder', undefined, 'folder-2');
    await hold.reached;
    writeFileSync(join(dest, 'keep.txt'), 'not an export\n');
    c.stopExport('folder-2');
    hold.release();
    expect(await second).toEqual(CANCELLED);
    expect(readdirSync(dest)).toEqual(['keep.txt']);
    expect(readdirSync(out).sort()).toEqual(['site']);
  });

  it('is too late once its files are moving into place: the export is delivered and recorded as it would have been', async () => {
    const { c, stages } = await site();
    const dest = join(temp('out'), 'site');
    // Asked the moment it says it is saving, before its files have moved.
    const said = c.send.bind(c);
    let movedWhenAsked: boolean | null = null;
    let calledOffWhenSaving: boolean | null = null;
    c.send = (channel: string, payload?: unknown) => {
      said(channel, payload);
      if (channel === 'export:progress' && (payload as ExportProgress).phase === 'save') {
        movedWhenAsked = existsSync(dest) && readdirSync(dest).length > 0;
        c.stopExport('late');
        // Nor does its project closing call it off from here on.
        c.cancelSiteExports();
        calledOffWhenSaving = [...(c as unknown as { exports: { siteExports: Set<{ abort: AbortController }> } }).exports.siteExports].some(
          (e) => e.abort.signal.aborted
        );
      }
    };
    const r = await c.buildStaticTo(dest, 'folder', undefined, 'late');
    expect(movedWhenAsked).toBe(false);
    expect(calledOffWhenSaving).toBe(false);
    expect(stages.at(-1)).toEqual({ id: 'late', phase: 'save' });
    expect(r).toMatchObject({ ok: true, path: dest });
    expect(r.cancelled).toBeUndefined();
    expect(existsSync(join(dest, 'index.html'))).toBe(true);
    expect(c.snapshot()!.recentExports.map((e) => e.path)).toEqual([dest]);
  });

  it('builds nothing when called off while the folder is being chosen, whatever folder is chosen', async () => {
    const { c, dir, stages } = await site();
    const before = delivered(c, dir);
    const parent = temp('out');
    env.chosen = parent;
    // Called off while the chooser is open, then a folder is chosen all the same.
    env.chooser = async () => c.stopExport('chooser');
    expect(await c.exportStatic('folder', undefined, 'chooser')).toEqual(CANCELLED);
    // Or the chooser is dismissed: still said as called off.
    env.chosen = null;
    env.chooser = async () => c.stopExport('dismissed');
    expect(await c.exportStatic('folder', undefined, 'dismissed')).toEqual(CANCELLED);
    expect(env.signals).toEqual([]);
    expect(stages).toEqual([]);
    expect(readdirSync(parent)).toEqual([]);
    expect(delivered(c, dir)).toEqual(before);
  });

  it('opens no chooser when called off before the folder is chosen', async () => {
    const { c } = await site();
    env.chosen = temp('out');
    const ready = partOf<{ toolsUnready: (s: unknown) => Promise<string | null> }>(c, 'tools').toolsUnready.bind(partOf(c, 'tools'));
    partOf<{ toolsUnready: (s: unknown) => Promise<string | null> }>(c, 'tools').toolsUnready = async (s) => (
      c.stopExport('early'),
      ready(s)
    );
    expect(await c.exportStatic('folder', undefined, 'early')).toEqual(CANCELLED);
    expect(env.choosers).toBe(0);
    expect(env.signals).toEqual([]);
  });

  it('says it was closed, not canceled, when its project closes while it builds, and stops the build', async () => {
    const { c } = await site();
    let building!: () => void;
    const started = new Promise<void>((r) => (building = r));
    env.duringBuild = (signal) =>
      new Promise<void>((resolve) => {
        building();
        signal?.addEventListener('abort', () => resolve(), { once: true });
      });
    const dest = join(temp('out'), 'site');
    const exporting = c.buildStaticTo(dest, 'folder', undefined, 'closing');
    await started;
    await c.close();
    expect(await exporting).toEqual({ ok: false, message: 'The project was closed before the export finished.', warnings: [] });
    expect(env.signals[0]?.aborted).toBe(true);
    expect(existsSync(dest)).toBe(false);
  });

  it('is called off when its editor goes away (cancelSiteExports), saying so as a closed project does', async () => {
    const { c } = await site();
    let buildStarted!: (signal: AbortSignal | undefined) => void;
    const started = new Promise<AbortSignal | undefined>((resolve) => {
      buildStarted = resolve;
    });
    env.duringBuild = (signal) =>
      new Promise<void>((resolve) => {
        signal?.addEventListener('abort', () => resolve(), { once: true });
        buildStarted(signal);
      });
    const exporting = c.buildStaticTo(join(temp('out'), 'site'), 'folder', undefined, 'gone');
    const signal = await Promise.race([
      started,
      exporting.then((result) => {
        throw new Error(`Export finished before the build started: ${result.message}`);
      })
    ]);
    c.cancelSiteExports();
    expect(signal?.aborted).toBe(true);
    expect(await exporting).toMatchObject({ ok: false, message: 'The project was closed before the export finished.' });
  });
});

describe('the long steps a website export can be called off in (#1891)', () => {
  it('stops writing a ZIP file at the next file, leaving no part of it and an existing one as it was', async () => {
    const src = temp('site');
    for (let i = 0; i < 5; i++) writeFileSync(join(src, `page-${i}.html`), `<p>${i}</p>`);
    const out = temp('out');
    const zip = join(out, 'site.zip');
    writeFileSync(zip, 'the export delivered before');
    let added = 0;
    const committed = vi.fn(async () => undefined);
    await expect(
      zipDirectory(src, zip, '', committed, () => {
        if (++added > 2) throw new Error('called off');
      })
    ).rejects.toThrow('called off');
    expect(added).toBe(3);
    expect(committed).not.toHaveBeenCalled();
    expect(readdirSync(out)).toEqual(['site.zip']);
    expect(readFileSync(zip, 'utf8')).toBe('the export delivered before');
  });

  it('copies nothing more to another disk once called off, and leaves no part of the folder', async () => {
    const src = temp('site');
    for (let i = 0; i < 5; i++) writeFileSync(join(src, `page-${i}.html`), `<p>${i}</p>`);
    const out = temp('out');
    const dest = join(out, 'site');
    let copied: string[] | null = null;
    // Copied rather than moved, as to another disk; called off before it began.
    await expect(
      publishFolder(
        src,
        dest,
        async () => {
          const tmp = readdirSync(out).find((n) => n.endsWith('.tmp'));
          copied = tmp ? filesIn(join(out, tmp)) : [];
          throw new Error('called off');
        },
        { stopped: () => true }
      )
    ).rejects.toThrow('called off');
    expect(copied).toEqual([]);
    expect(readdirSync(out)).toEqual([]);
    expect(filesIn(src)).toHaveLength(5);
  });

  it('looks at no more built files once called off', async () => {
    const dir = temp('built');
    for (let i = 0; i < 3; i++) writeFileSync(join(dir, `page-${i}.html`), `<p>${i}</p>`);
    const abort = new AbortController();
    const seen: string[] = [];
    await cleanBuiltSite(dir, (rel) => (seen.push(rel), abort.abort()), { signal: abort.signal });
    expect(seen).toHaveLength(1);
  });
});
