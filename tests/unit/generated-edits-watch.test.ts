/**
 * A generated file edited outside the app (issue 2237) is named in Project health as soon as the watch tells of it, or
 * the editor window is focused again, not at the next unrelated save. The preview's dev server shows the edit at once,
 * so the project must say so at once too.
 *
 * The controller's watches here are told what changed by the test, as the system tells them, file by file.
 */
import { existsSync, mkdtempSync, promises as fsp, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '' }));
type FakeWatch = { tell: (event: string, file: string | null) => void; watch: import('node:events').EventEmitter & { close(): void } };
const watches = vi.hoisted(() => new Map<string, FakeWatch>());
vi.mock('../../src/main/folder-watch', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    watchTree: (dir: string, tell: (event: string, file: string | null) => void) => {
      const watch = Object.assign(new EventEmitter(), { close: () => watches.get(dir)?.watch === watch && watches.delete(dir) });
      watches.set(dir, { tell, watch });
      return watch;
    }
  };
});
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {},
  utilityProcess: {}
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { STATIC_PAGE_JS } = await import('@generator/static-pages');
type EditOperation = import('@shared/ops').EditOperation;

type Session = InstanceType<typeof ProjectSession>;
const dirs: string[] = [];
const controllers: InstanceType<typeof Controller>[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-generated-edits-${name}-`)));
  dirs.push(d);
  return d;
};

beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

type Attaching = { attach(s: unknown, workspace: object, runtime: object): Promise<void> };
const ROUTE = 'src/routes/+page.svelte';
const WAIT = { timeout: 5000, interval: 20 };

/** A project open for editing in a controller, its watches running (no preview). */
async function openInController() {
  const dir = join(temp('project'), 'site');
  await (await ProjectSession.create(dir, createStarterState('business', 'Generated Edits', false))).close();
  const session = await ProjectSession.open(dir, 'this-window');
  const c = new Controller(() => null);
  c.send = () => undefined;
  controllers.push(c);
  await partOf<Attaching>(c, 'lifecycle').attach(session, {}, { state: 'error', message: 'No preview in this test.' });
  /** The system telling the watches that each of `files` (project-relative, with /) changed, by its own name for it. */
  const tell = (...files: string[]) => {
    for (const f of files) {
      const root = [...watches.keys()]
        .filter((w) => f.startsWith(`${relative(dir, w).split(sep).join('/')}/`))
        .sort((x, y) => y.length - x.length)[0];
      expect(root, `no watch covers ${f}`).toBeDefined();
      watches.get(root)!.tell('change', relative(root, join(dir, f)));
    }
  };
  /** The generated files the app claims, project-relative. */
  const claimed = () => Object.keys((session as unknown as { generated: { files: Record<string, string> } }).generated.files);
  return { dir, c, session, tell, claimed, home: session.state.site.homePageId };
}

const named = (s: Session) => s.shownConflicts.filter((c) => c.kind === 'generated').map((c) => c.path);
const edit = (dir: string, rel: string, extra = '\n<!-- edited in another editor -->\n') => {
  const before = readFileSync(join(dir, rel), 'utf8');
  writeFileSync(join(dir, rel), before + extra);
  return before;
};

describe('a generated file edited outside the app', () => {
  it('is named in conflict as soon as the watch tells of a route saved in another editor, and kept as saved', async () => {
    const { dir, session, tell } = await openInController();
    // What the editor was told of the generated files in conflict, each time it was told the project changed.
    const told: string[] = [];
    session.on('changed', () => told.push(named(session).join()));
    expect(named(session)).toEqual([]);
    edit(dir, ROUTE);
    const saved = readFileSync(join(dir, ROUTE), 'utf8');
    const revision = session.revision;
    const undo = session.historyInfo().undoLabel;
    tell(ROUTE);
    await vi.waitFor(() => expect(named(session)).toEqual([ROUTE]), WAIT);
    // The editor is told, so Project health shows it.
    await vi.waitFor(() => expect(told).toContain(ROUTE), WAIT);
    // Named, not a change to the project: no new revision, nothing for Undo.
    expect(session.revision).toBe(revision);
    expect(session.historyInfo().undoLabel).toBe(undo);
    // The edit is someone else's: never written over.
    expect(readFileSync(join(dir, ROUTE), 'utf8')).toBe(saved);
  });

  it('is named for a generated section under src/lib/siteorigin/generated, and no longer once it is put back', async () => {
    const { dir, session, tell, claimed } = await openInController();
    const section = claimed().find((p) => p.startsWith('src/lib/siteorigin/generated/') && p.endsWith('.svelte'));
    expect(section).toBeDefined();
    const before = edit(dir, section!);
    tell(section!);
    await vi.waitFor(() => expect(named(session)).toEqual([section]), WAIT);
    writeFileSync(join(dir, section!), before);
    tell(section!);
    await vi.waitFor(() => expect(named(session)).toEqual([]), WAIT);
  });

  it('is named when the editor window is focused again, even when no watch told of it, wherever it is', async () => {
    const { dir, c, session, claimed } = await openInController();
    const section = claimed().find((p) => p.startsWith('src/lib/siteorigin/generated/') && p.endsWith('.svelte'))!;
    edit(dir, ROUTE);
    edit(dir, section);
    c.windowFocused();
    await vi.waitFor(() => expect(named(session).sort()).toEqual([section, ROUTE].sort()), WAIT);
  });

  it('puts back a watch of generated files that ended when the editor window is focused again', async () => {
    const { dir, c, session, tell } = await openInController();
    const routes = join(dir, 'src', 'routes');
    const ended = watches.get(routes)!;
    ended.watch.emit('error', new Error('EMFILE: too many open files, watch'));
    ended.watch.close();
    expect(watches.has(routes)).toBe(false);
    c.windowFocused();
    await vi.waitFor(() => expect(watches.has(routes)).toBe(true), WAIT);
    edit(dir, ROUTE);
    tell(ROUTE);
    await vi.waitFor(() => expect(named(session)).toEqual([ROUTE]), WAIT);
  });

  it('is not mistaken for the app’s own publication of the same files', async () => {
    const { c, session, tell, home, claimed } = await openInController();
    const publish = vi.spyOn(session as unknown as { publishInstalled(): Promise<string[]> }, 'publishInstalled');
    expect((await c.apply({ operations: [{ type: 'page.update', pageId: home, title: 'Retitled in the app' }] })).ok).toBe(true);
    const writes = publish.mock.calls.length;
    // Every generated file the app claims is told of, as a save that wrote them all would be.
    tell(...claimed().filter((p) => p.startsWith('src/routes/') || p.startsWith('src/lib/siteorigin/generated/')));
    const check = vi.spyOn(session, 'checkGeneratedFiles');
    await vi.waitFor(() => expect(check).toHaveBeenCalled(), WAIT);
    await check.mock.results[0].value;
    expect(named(session)).toEqual([]);
    expect(publish.mock.calls.length).toBe(writes);
  });

  it('is no longer named once put back as the app generates it now, after an edit in the app changed it', async () => {
    const { dir, c, session, tell, home } = await openInController();
    const first = edit(dir, ROUTE);
    tell(ROUTE);
    await vi.waitFor(() => expect(named(session)).toEqual([ROUTE]), WAIT);
    // The page changes in the app while its route is held: the app would write something else there now.
    expect((await c.apply({ operations: [{ type: 'page.update', pageId: home, seoTitle: 'Retitled in the app' }] })).ok).toBe(true);
    const now = (session as unknown as { generate(state: unknown, dev: boolean): Map<string, string> })
      .generate(session.state, false)
      .get(ROUTE)!;
    expect(now).not.toBe(first);
    expect(readFileSync(join(dir, ROUTE), 'utf8')).not.toBe(now);
    expect(named(session)).toEqual([ROUTE]);
    // Saved in the other editor as exactly that: nothing of anyone else's is left to keep.
    writeFileSync(join(dir, ROUTE), now);
    tell(ROUTE);
    await vi.waitFor(() => expect(named(session)).toEqual([]), WAIT);
  });

  it('waits while an AI request holds the project, and is named once it has ended', async () => {
    const { dir, c, session, tell } = await openInController();
    const check = vi.spyOn(session, 'checkGeneratedFiles');
    await session.beginRun('run_a');
    edit(dir, ROUTE);
    tell(ROUTE);
    await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(1), WAIT);
    expect(await check.mock.results[0].value).toBe('busy');
    expect(named(session)).toEqual([]);
    await session.abortRun();
    c.aiEnded();
    await vi.waitFor(() => expect(named(session)).toEqual([ROUTE]), WAIT);
    expect([...(check.mock.calls[1][0] as Iterable<string>)]).toEqual([ROUTE]);
  });

  it('looks at every generated file when the routes watch cannot say what changed, without reading the documents', async () => {
    const { dir, session, claimed } = await openInController();
    const whole = vi.spyOn(session, 'reloadFromDisk');
    const looked = vi.spyOn(session, 'reloadChanged');
    const other = claimed().find((p) => p.startsWith('src/routes/') && p.endsWith('/+page.svelte') && p !== ROUTE)!;
    edit(dir, ROUTE);
    edit(dir, other);
    watches.get(join(dir, 'src', 'routes'))!.tell('change', null);
    await vi.waitFor(() => expect(named(session).sort()).toEqual([other, ROUTE].sort()), WAIT);
    expect(whole).not.toHaveBeenCalled();
    expect(looked).not.toHaveBeenCalled();
  });

  it('found only as a publication was about to replace it, still keeps pages from being plain HTML once looked at', async () => {
    const dir = join(temp('project'), 'site');
    const s = await ProjectSession.create(dir, createStarterState('business', 'Generated Edits', false));
    try {
      const home = s.state.site.homePageId;
      const about = s.state.site.pageOrder.find((id) => id !== home)!;
      // A landing page asking for plain HTML, as the static pages' own tests make it.
      const landing = { kind: 'page' as const, id: 'pg_landing' };
      const plain = [
        { type: 'page.create', pageId: landing.id, title: 'Landing', route: '/landing/' },
        { type: 'node.insert', owner: landing, componentId: 'hero.centered', index: 0 },
        { type: 'page.update', pageId: landing.id, showHeader: false, preferStaticHtml: true }
      ] as EditOperation[];
      expect((await s.apply({ operations: plain }, { label: 'Plain' })).ok).toBe(true);
      const files = (s as unknown as { generated: { files: Record<string, string> } }).generated.files;
      const modules = Object.keys(files).filter((p) => p.endsWith('/+page.js') && readFileSync(join(dir, p), 'utf8') === STATIC_PAGE_JS);
      expect(modules.length).toBeGreaterThan(0);
      // Another page's route is saved in another editor just as the app writes its replacement.
      const route = Object.keys(files).find(
        (p) => p.startsWith('src/routes/') && p.endsWith('/+page.svelte') && p !== ROUTE && !modules.includes(p)
      )!;
      const file = join(dir, route);
      const theirs = `${readFileSync(file, 'utf8')}\n<script>console.log('theirs');</script>\n`;
      const open = fsp.open.bind(fsp) as (...a: unknown[]) => Promise<unknown>;
      let fired = false;
      vi.spyOn(fsp, 'open').mockImplementation((async (p: string, flags?: unknown, ...rest: unknown[]) => {
        if (!fired && flags === 'wx' && dirname(String(p)) === dirname(file) && String(p).endsWith('.tmp')) {
          fired = true;
          writeFileSync(file, theirs);
        }
        return open(p, flags, ...rest);
      }) as typeof fsp.open);
      const pageId = Object.keys(s.state.pages).find((id) => route.includes(`/${s.state.pages[id].route.replace(/^\//, '')}/`)) ?? about;
      expect(
        (await s.apply({ operations: [{ type: 'page.update', pageId, seoTitle: 'Retitled in the app' }] }, { label: 'Retitle' })).ok
      ).toBe(true);
      vi.restoreAllMocks();
      expect(fired).toBe(true);
      expect(named(s)).toEqual([route]);
      expect(readFileSync(file, 'utf8')).toBe(theirs);
      // Too late for that publication to stop serving the plain-HTML page without the scripts the edit may need.
      expect(modules.every((m) => existsSync(join(dir, m)))).toBe(true);
      // The look the watch makes at the edited file finishes what the publication could not.
      expect(await s.checkGeneratedFiles([route])).toBe('checked');
      expect(s.keptPageModules.sort()).toEqual([...modules].sort());
      expect(modules.some((m) => existsSync(join(dir, m)))).toBe(false);
      // And once that is done, a look at the same file changes nothing.
      const publish = vi.spyOn(s as unknown as { publishInstalled(): Promise<string[]> }, 'publishInstalled');
      expect(await s.checkGeneratedFiles([route])).toBe('checked');
      expect(publish).not.toHaveBeenCalled();
    } finally {
      await s.close().catch(() => undefined);
    }
  });
});
