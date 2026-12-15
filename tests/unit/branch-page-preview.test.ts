/**
 * Live page previews of conversation branches' designs (#5172): prepared on the one preview server from a branch's
 * design state alone (#5168), several at once, each with its own page, components and every stylesheet, refreshed in
 * place under the handle the editor holds as a branch's head moves on, and let go of by handle, as the preview stops or
 * as the project closes. Nothing of the project changes, and no version of it is saved.
 */
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BranchPagePreview } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import { ISOLATED_DIR, PREVIEW_MODULE, SAVED_PAGE_STYLES } from '@shared/component-preview';
import { partOf } from './controller-parts';

/** A stand-in for Electron's utility process that starts at once and exits when asked to stop. */
class FakeWorker extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exited = false;
  postMessage(m: { type: string }) {
    if (m.type === 'start') queueMicrotask(() => this.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' }));
    // The preview holds a save's hot updates when asked (runtime/manager.ts hold), as the real one does, so no save waits
    // out HOLD_ACK_MS.
    if (m.type === 'hold') queueMicrotask(() => this.emit('message', { type: 'held', id: (m as { id?: string }).id }));
    if (m.type === 'stop') this.kill();
  }
  kill() {
    if (this.exited) return true;
    this.exited = true;
    queueMicrotask(() => this.emit('exit', 0));
    return true;
  }
}

const env = vi.hoisted(() => ({ userData: '' }));

/**
 * Every preview written, counted, and the next write (once its files are in place) or removal (before its files go)
 * held when asked.
 */
const writes = vi.hoisted(() => {
  const gates: Record<'write' | 'remove', { entered: () => void; wait: Promise<void> } | null> = { write: null, remove: null };
  const pass = async (at: 'write' | 'remove') => {
    const g = gates[at];
    if (!g) return;
    gates[at] = null;
    g.entered();
    await g.wait;
  };
  return {
    count: 0,
    /** Hold the next write or removal: `entered` once it is held there, until `go`. */
    hold(at: 'write' | 'remove' = 'write') {
      let entered!: () => void;
      let go!: () => void;
      const reached = new Promise<void>((r) => (entered = r));
      gates[at] = { entered, wait: new Promise<void>((r) => (go = r)) };
      return { entered: reached, go };
    },
    async written() {
      this.count++;
      await pass('write');
    },
    removing: () => pass('remove')
  };
});
vi.mock('../../src/main/runtime/component-preview', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/runtime/component-preview')>();
  return {
    ...real,
    writeComponentPreview: async (...args: Parameters<typeof real.writeComponentPreview>) => {
      const r = await real.writeComponentPreview(...args);
      await writes.written();
      return r;
    },
    removeComponentPreview: async (...args: Parameters<typeof real.removeComponentPreview>) => {
      await writes.removing();
      return real.removeComponentPreview(...args);
    }
  };
});
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {
    showSaveDialog: async () => ({ canceled: true }),
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showMessageBox: async () => ({ response: 0 })
  },
  utilityProcess: { fork: () => new FakeWorker() }
}));

const { createStarterState } = await import('@catalogue/starters');
const { ProjectSession } = await import('../../src/main/project/session');
const { Controller } = await import('../../src/main/controller');
const { previewEntry } = await import('@runtime/dev-plugin');
const { branchPreviewRequest } = await import('../../src/main/runtime/component-preview');
const { BRANCH_STATE_GONE } = await import('../../src/main/project/session-branches');

type Session = InstanceType<typeof ProjectSession>;

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-branch-preview-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const URL = 'http://127.0.0.1:5173';
/** A preview server that is running and ready, as the lifecycle sees one. */
const readyServer = () => ({
  url: URL,
  status: { state: 'ready', url: URL },
  stop: async () => undefined,
  exited: Promise.resolve(),
  logs: [],
  hold: async () => () => undefined,
  notifyRevision: () => undefined,
  warmRoute: () => undefined,
  onGone: () => () => undefined
});

/** A project opened in a controller whose preview server is running, as the editor has it. */
async function opened() {
  const dir = temp('project');
  await (await ProjectSession.create(dir, createStarterState('business', 'Harbour Lane', false))).close();
  const c = new Controller(() => null);
  c.send = () => undefined;
  partOf(c, 'runtime').startRuntime = async () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  (c as unknown as { dev: unknown }).dev = readyServer();
  return { c, dir, opening: c.openingKey!, s: c.session! };
}

/** Conversation `id` saved as the store saves one, so its saves make it a branch. */
function chat(dir: string, id: string) {
  mkdirSync(join(dir, '.siteorigin', 'sessions', 'chat'), { recursive: true });
  writeFileSync(join(dir, '.siteorigin', 'sessions', 'chat', `${id}.json`), JSON.stringify({ id, title: id, createdAt: '', messages: [] }));
}
async function edit(s: Session, operations: EditOperation[], label = 'Edit') {
  const r = await s.apply({ operations }, { label });
  expect(r.error?.message).toBeUndefined();
  expect(r.ok).toBe(true);
}
/** Fork `child` of `parent` at the project as it stands. */
async function fork(s: Session, parent: string, child: string) {
  const start = await s.forkStart(parent);
  return s.forkRecord(start, parent, child, null, null);
}
const headOf = (s: Session, id: string) =>
  (
    JSON.parse(readFileSync(join(s.dir, '.siteorigin', 'history', 'history.json'), 'utf8')) as {
      branches: Record<string, { head: string }>;
    }
  ).branches[id].head;

/**
 * A design of its own in the open conversation: its brand color, a component of its own with that color as its
 * background, and Custom CSS naming it, each in a different stylesheet of the site.
 */
async function design(s: Session, tag: string, color: string) {
  await edit(s, [{ type: 'token.set', tokenId: 'color.background', value: color }], `${tag} palette`);
  await edit(s, [{ type: 'component.create', name: `${tag} badge` }], `${tag} badge`);
  const def = Object.values(s.state.components).find((d) => d.name === `${tag} badge`)!;
  await edit(
    s,
    [
      {
        type: 'node.setStyle',
        owner: { kind: 'component', id: def.id },
        nodeId: def.tree!.rootIds[0],
        scope: 'base',
        property: 'color',
        value: color
      }
    ],
    `${tag} badge color`
  );
  await edit(s, [{ type: 'site.update', globalCss: `.${tag}-only { outline: 3px solid ${color}; }` }], `${tag} custom CSS`);
  // Its words, and its component placed, on the home page.
  const home = { kind: 'page' as const, id: s.state.site.homePageId };
  await edit(
    s,
    [
      { type: 'node.insert', owner: home, primitive: 'heading', text: `${tag} words` },
      { type: 'node.insert', owner: home, definitionId: def.id }
    ],
    `${tag} home`
  );
}

/** Two branches forked from the same design, each with a design of its own, and the project back where both started. */
async function twoBranches(dir: string, s: Session) {
  chat(dir, 'c_root');
  await s.ownBranch('c_root');
  await fork(s, 'c_root', 'c_a');
  await fork(s, 'c_root', 'c_b');
  for (const [id, tag, color] of [
    ['c_a', 'alpha', '#a10001'],
    ['c_b', 'bravo', '#b20002']
  ] as const) {
    await s.ownBranch(id);
    await design(s, tag, color);
    // Back to where both started, saving into no branch.
    await s.ownBranch(null);
    for (let i = 0; i < 5; i++) expect((await s.undo()).ok).toBe(true);
  }
}

const isolated = (dir: string) => join(dir, '.siteorigin', 'cache', 'dev', ISOLATED_DIR);
const folders = (dir: string) => (existsSync(isolated(dir)) ? readdirSync(isolated(dir)).filter((n) => !n.startsWith('.')) : []);
/** Everything a preview's key holds but its stylesheets: its page, the components and library it imports. */
function modules(dir: string, key: string): string {
  const out: string[] = [];
  const walk = (at: string) => {
    for (const name of readdirSync(at)) {
      const abs = join(at, name);
      if (statSync(abs).isDirectory()) walk(abs);
      else if (!name.endsWith('.css')) out.push(readFileSync(abs, 'utf8'));
    }
  };
  walk(join(isolated(dir), key));
  return out.join('\n');
}
const styles = (dir: string, key: string) =>
  Object.fromEntries(SAVED_PAGE_STYLES.map((p) => [p.split('/').pop()!, readFileSync(join(isolated(dir), key, p), 'utf8')]));

/** Every file under the project's `src/`, by path, with a hash of what it holds. */
function srcFiles(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (at: string) => {
    for (const name of readdirSync(at)) {
      const abs = join(at, name);
      if (statSync(abs).isDirectory()) walk(abs);
      else out[relative(dir, abs)] = createHash('sha256').update(readFileSync(abs)).digest('hex');
    }
  };
  walk(join(dir, 'src'));
  return out;
}

function shown(r: BranchPagePreview): Extract<BranchPagePreview, { ok: true }> {
  if (!r.ok) throw new Error(r.message);
  return r;
}

describe('live previews of branches’ designs (#5172)', () => {
  it('shows several branches and a baseline at once on one preview server, each with only its own design', async () => {
    const { c, dir, opening, s } = await opened();
    await twoBranches(dir, s);
    const src = srcFiles(dir);
    const versions = s.versionsInfo().list.length;
    const [a, b, base] = await Promise.all([
      c.prepareBranchPagePreview({ source: { conversationId: 'c_a', at: 'head' }, page: null }, opening).then(shown),
      c.prepareBranchPagePreview({ source: { conversationId: 'c_b', at: 'head' }, page: null }, opening).then(shown),
      c.prepareBranchPagePreview({ source: { conversationId: 'c_a', at: 'base' }, page: null }, opening).then(shown)
    ]);
    // Each under a key of its own, on the same server's preview address, opening on Home.
    expect(new Set([a.key, b.key, base.key]).size).toBe(3);
    expect(folders(dir).sort()).toEqual([a.key, b.key, base.key].sort());
    for (const r of [a, b, base]) {
      expect(r.path).toBe(`/__siteorigin/component/${r.key}/`);
      expect(r.pageId).toBe(s.state.site.homePageId);
      expect(r.pages.map((p) => p.route)).toEqual(['/', '/about/', '/contact/']);
      expect(existsSync(join(isolated(dir), r.key, PREVIEW_MODULE))).toBe(true);
    }
    expect(a.stateRef).toBe(headOf(s, 'c_a'));
    expect(b.stateRef).toBe(headOf(s, 'c_b'));
    expect(base.stateRef).not.toBe(a.stateRef);

    // Every stylesheet each shows is made from its own design: the palette, the component styles and the Custom CSS.
    const [sa, sb, s0] = [styles(dir, a.key), styles(dir, b.key), styles(dir, base.key)];
    expect(sa['tokens.css']).toContain('#a10001');
    expect(sa['components.css']).toContain('#a10001');
    expect(sa['global.css']).toContain('.alpha-only');
    expect(sb['tokens.css']).toContain('#b20002');
    expect(sb['components.css']).toContain('#b20002');
    expect(sb['global.css']).toContain('.bravo-only');
    for (const css of Object.values(sa)) expect(css).not.toMatch(/#b20002|bravo/);
    for (const css of Object.values(sb)) expect(css).not.toMatch(/#a10001|alpha/);
    for (const css of Object.values(s0)) expect(css).not.toMatch(/#a10001|#b20002|alpha|bravo/);
    // So is the page each shows, with the components it holds.
    expect(modules(dir, a.key)).toContain('alpha words');
    expect(modules(dir, b.key)).toContain('bravo words');
    expect(modules(dir, a.key)).not.toMatch(/bravo/);
    expect(modules(dir, b.key)).not.toMatch(/alpha/);
    expect(modules(dir, base.key)).not.toMatch(/alpha|bravo/);
    // The page each shows loads those five from its own folder, never the project's (which the canvas loads).
    for (const r of [a, b, base]) {
      const folder = join(isolated(dir), r.key);
      const entry = previewEntry(
        r.key,
        (rel) => `/.siteorigin/cache/dev/isolated/${r.key}/${rel}`,
        (rel) => existsSync(join(folder, rel))
      );
      const imported = [...entry.matchAll(/^import "([^"]+\.css)";$/gm)].map((m) => m[1]);
      expect(imported).toEqual(SAVED_PAGE_STYLES.map((p) => `/.siteorigin/cache/dev/isolated/${r.key}/${p}`));
    }
    // Nothing of the project, the site's own stylesheets included, changed, and no version of it was saved.
    expect(srcFiles(dir)).toEqual(src);
    expect(s.state.tokens.overrides['color.background']).toBeUndefined();
    expect(s.versionsInfo().list.length).toBe(versions);
  });

  it('prepares a page by its ID or its address across branches, saying which branches have no such page', async () => {
    const { c, dir, opening, s } = await opened();
    chat(dir, 'c_root');
    await s.ownBranch('c_root');
    await fork(s, 'c_root', 'c_a');
    await fork(s, 'c_root', 'c_b');
    await s.ownBranch('c_a');
    await edit(s, [{ type: 'page.create', title: 'Pricing', route: '/pricing/' }], 'Add pricing');
    const pricing = Object.values(s.state.pages).find((p) => p.route === '/pricing/')!.id;
    await s.ownBranch(null);

    const ask = (id: string, page: { pageId: string } | { route: string }) =>
      c.prepareBranchPagePreview({ source: { conversationId: id, at: 'head' }, page }, opening);
    const [inA, inB] = await Promise.all([ask('c_a', { route: 'Pricing' }), ask('c_b', { route: '/pricing/' })]);
    expect(shown(inA)).toMatchObject({ pageId: pricing });
    expect(shown(inA).pages.map((p) => p.route)).toContain('/pricing/');
    expect(inB).toMatchObject({
      ok: false,
      reason: 'page-missing',
      message: 'That page isn’t in this design.',
      stateRef: headOf(s, 'c_b')
    });
    if (inB.ok || inB.reason !== 'page-missing') throw new Error('expected a missing page');
    expect(inB.pages.map((p) => p.route)).toEqual(['/', '/about/', '/contact/']);
    // Nothing was written for it, and its handle shows another page when asked.
    expect(folders(dir)).toEqual([shown(inA).key]);
    const about = inB.pages[1].id;
    expect(
      shown(
        await c.prepareBranchPagePreview(
          { source: { conversationId: 'c_b', at: 'head' }, page: { pageId: about }, handle: inB.handle },
          opening
        )
      )
    ).toMatchObject({
      handle: inB.handle,
      pageId: about
    });
    // By ID too.
    expect(await ask('c_b', { pageId: pricing })).toMatchObject({ ok: false, reason: 'page-missing' });
    expect(shown(await ask('c_a', { pageId: pricing })).pageId).toBe(pricing);
  });

  it('prepares a handle again in its place as its branch’s head moves, and keeps it as it is while nothing moved', async () => {
    const { c, dir, opening, s } = await opened();
    chat(dir, 'c_a');
    await s.ownBranch('c_a');
    await edit(s, [{ type: 'token.set', tokenId: 'color.background', value: '#a10001' }]);
    const source = { conversationId: 'c_a', at: 'head' } as const;
    const pins = () => (s as unknown as { designPins: Set<unknown> }).designPins.size;
    const first = shown(await c.prepareBranchPagePreview({ source, page: null }, opening));
    expect(pins()).toBe(1);
    // Asked again with nothing moved: the same files, written once, and the same design held once.
    const wrote = writes.count;
    const same = shown(await c.prepareBranchPagePreview({ source, page: null, handle: first.handle }, opening));
    expect(same).toEqual(first);
    expect(writes.count).toBe(wrote);
    expect(folders(dir)).toEqual([first.key]);
    expect(pins()).toBe(1);

    await edit(s, [{ type: 'token.set', tokenId: 'color.background', value: '#c30003' }]);
    const moved = shown(await c.prepareBranchPagePreview({ source, page: null, handle: first.handle }, opening));
    expect(moved.handle).toBe(first.handle);
    expect(moved.stateRef).toBe(headOf(s, 'c_a'));
    expect(moved.stateRef).not.toBe(first.stateRef);
    // A new key at a new address, and the one before is gone, so its modules are never served again.
    expect(moved.key).not.toBe(first.key);
    expect(moved.path).not.toBe(first.path);
    expect(folders(dir)).toEqual([moved.key]);
    expect(styles(dir, moved.key)['tokens.css']).toContain('#c30003');
    expect(styles(dir, moved.key)['tokens.css']).not.toContain('#a10001');
    expect(pins()).toBe(1);

    // Asked in turn, one after another: the second waits for the first, and the last asked is what the handle shows.
    await edit(s, [{ type: 'token.set', tokenId: 'color.background', value: '#d40004' }]);
    const read = vi.spyOn(s, 'branchSite');
    const held = writes.hold();
    const one = c.prepareBranchPagePreview({ source, page: { route: '/about/' }, handle: first.handle }, opening);
    await held.entered;
    const two = c.prepareBranchPagePreview({ source, page: null, handle: first.handle }, opening);
    await new Promise((r) => setTimeout(r, 20));
    expect(read).toHaveBeenCalledTimes(1);
    held.go();
    const [about, last] = await Promise.all([one, two]);
    read.mockRestore();
    expect(shown(about).pageId).toBe(Object.values(s.state.pages).find((p) => p.route === '/about/')!.id);
    expect(shown(last).pageId).toBe(s.state.site.homePageId);
    expect(folders(dir)).toEqual([shown(last).key]);
    expect(pins()).toBe(1);

    // A page the head no longer has leaves nothing of the design before on show.
    await edit(s, [{ type: 'page.create', title: 'Team', route: '/team/' }]);
    const team = Object.values(s.state.pages).find((p) => p.route === '/team/')!.id;
    expect(shown(await c.prepareBranchPagePreview({ source, page: { pageId: team }, handle: first.handle }, opening)).pageId).toBe(team);
    await edit(s, [{ type: 'page.remove', pageId: team }]);
    expect(await c.prepareBranchPagePreview({ source, page: { pageId: team }, handle: first.handle }, opening)).toMatchObject({
      ok: false,
      reason: 'page-missing',
      handle: first.handle
    });
    expect(folders(dir)).toEqual([]);
    expect(pins()).toBe(0);
  });

  it('answers only in the opening it was asked in, and only for a design a branch holds now', async () => {
    const { c, dir, opening, s } = await opened();
    chat(dir, 'c_a');
    await s.ownBranch('c_a');
    await edit(s, [{ type: 'token.set', tokenId: 'color.background', value: '#a10001' }]);
    const source = { conversationId: 'c_a', at: 'head' } as const;
    const closed = { ok: false, reason: 'project-closed', message: 'That project is no longer open.' };
    expect(await c.prepareBranchPagePreview({ source, page: null }, 'another opening')).toEqual(closed);
    const made = shown(await c.prepareBranchPagePreview({ source, page: null }, opening));
    expect(await c.prepareBranchPagePreview({ source, page: null, handle: made.handle }, 'another opening')).toEqual(closed);
    // Released only in its own opening.
    await c.releaseBranchPagePreview(made.handle, 'another opening');
    expect(folders(dir)).toEqual([made.key]);

    // A state ref while a branch holds it, and never one it no longer holds, or a malformed request.
    const byRef = shown(await c.prepareBranchPagePreview({ source: { stateRef: made.stateRef }, page: null }, opening));
    expect(byRef.stateRef).toBe(made.stateRef);
    await edit(s, [{ type: 'token.set', tokenId: 'color.background', value: '#c30003' }]);
    const gone = { ok: false, reason: 'state-unavailable', message: BRANCH_STATE_GONE };
    expect(await c.prepareBranchPagePreview({ source: { stateRef: made.stateRef }, page: null }, opening)).toEqual(gone);
    expect(await c.prepareBranchPagePreview({ source: { conversationId: 'c_none', at: 'head' }, page: null }, opening)).toEqual(gone);
    // A handle that showed something keeps it when its design can't be read, and says so under its handle.
    expect(await c.prepareBranchPagePreview({ source: { stateRef: made.stateRef }, page: null, handle: made.handle }, opening)).toEqual({
      ...gone,
      handle: made.handle
    });
    expect(folders(dir).sort()).toEqual([made.key, byRef.key].sort());
    for (const bad of [null, { source: { conversationId: 'c_a', at: 'tip' }, page: null }, { source: { stateRef: 'x' }, page: 'home' }])
      expect(await c.prepareBranchPagePreview(bad, opening)).toEqual({
        ok: false,
        reason: 'invalid-request',
        message: 'That is not a branch preview request.'
      });
    expect(await c.prepareBranchPagePreview({ source, page: null, handle: `b_${'0'.repeat(24)}` }, opening)).toEqual({
      ok: false,
      reason: 'preview-gone',
      message: 'That preview is no longer there. Prepare it again.'
    });

    // Nothing is prepared while the preview isn't running, and no handle is kept for it.
    const handles = () => (partOf(c, 'pagePreviews') as unknown as { branchPreviews: Map<string, unknown> }).branchPreviews.size;
    const before = handles();
    (c as unknown as { dev: unknown }).dev = null;
    expect(await c.prepareBranchPagePreview({ source, page: null }, opening)).toEqual({
      ok: false,
      reason: 'not-running',
      message: 'The preview is not running.'
    });
    expect(handles()).toBe(before);
    expect(await c.prepareBranchPagePreview({ source, page: null, handle: made.handle }, opening)).toEqual({
      ok: false,
      reason: 'not-running',
      message: 'The preview is not running.',
      handle: made.handle
    });
  });

  it('lets go of a preview by handle, of every one as the preview stops or the project closes, and of one being prepared meanwhile', async () => {
    const { c, dir, opening, s } = await opened();
    await twoBranches(dir, s);
    const pins = () => (s as unknown as { designPins: Set<unknown> }).designPins.size;
    const a = shown(await c.prepareBranchPagePreview({ source: { conversationId: 'c_a', at: 'head' }, page: null }, opening));
    const b = shown(await c.prepareBranchPagePreview({ source: { conversationId: 'c_b', at: 'head' }, page: null }, opening));
    expect(pins()).toBe(2);
    await c.releaseBranchPagePreview(a.handle, opening);
    expect(folders(dir)).toEqual([b.key]);
    expect(pins()).toBe(1);
    expect(
      await c.prepareBranchPagePreview({ source: { conversationId: 'c_a', at: 'head' }, page: null, handle: a.handle }, opening)
    ).toMatchObject({
      ok: false,
      reason: 'preview-gone'
    });
    // Released twice, nothing more happens.
    await c.releaseBranchPagePreview(a.handle, opening);

    // Released while it is being prepared again: what it was about to show is never written, or goes once it is.
    const read = s.branchSite.bind(s);
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    const held = vi.spyOn(s, 'branchSite').mockImplementation(async (source) => {
      const r = await read(source);
      await gate;
      return r;
    });
    await s.ownBranch('c_b');
    await edit(s, [{ type: 'token.set', tokenId: 'color.background', value: '#c30003' }]);
    await s.ownBranch(null);
    const again = c.prepareBranchPagePreview({ source: { conversationId: 'c_b', at: 'head' }, page: null, handle: b.handle }, opening);
    await vi.waitFor(() => expect(held).toHaveBeenCalled());
    await c.releaseBranchPagePreview(b.handle, opening);
    go();
    expect(await again).toMatchObject({ ok: false, reason: 'preview-gone' });
    expect(folders(dir)).toEqual([]);
    expect(pins()).toBe(0);
    held.mockRestore();

    // Closing the project waits for one being prepared, and leaves no preview of it behind.
    shown(await c.prepareBranchPagePreview({ source: { conversationId: 'c_a', at: 'head' }, page: null }, opening));
    let release!: () => void;
    const paused = new Promise<void>((r) => (release = r));
    vi.spyOn(s, 'branchSite').mockImplementation(async (source) => {
      const r = await read(source);
      await paused;
      return r;
    });
    const late = c.prepareBranchPagePreview({ source: { conversationId: 'c_b', at: 'base' }, page: null }, opening);
    const closing = c.close();
    release();
    await closing;
    // Settled before the close was done, whatever it came to, and nothing it wrote is left, a draft included.
    let settled = false;
    void late.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(true);
    expect(existsSync(isolated(dir)) ? readdirSync(isolated(dir)) : []).toEqual([]);
  });

  it('waits, as it lets go of a preview, for a write under way for it, and leaves nothing that write made', async () => {
    const { c, dir, opening, s } = await opened();
    chat(dir, 'c_a');
    await s.ownBranch('c_a');
    await edit(s, [{ type: 'token.set', tokenId: 'color.background', value: '#a10001' }]);
    const source = { conversationId: 'c_a', at: 'head' } as const;
    const pins = () => (s as unknown as { designPins: Set<unknown> }).designPins.size;
    const settled = (p: Promise<unknown>) => {
      const at = { done: false };
      void p.then(() => (at.done = true));
      return at;
    };
    const first = shown(await c.prepareBranchPagePreview({ source, page: null }, opening));
    await edit(s, [{ type: 'token.set', tokenId: 'color.background', value: '#c30003' }]);

    // Released while its new files are being put in place: done only once they are gone too.
    let held = writes.hold();
    const refresh = c.prepareBranchPagePreview({ source, page: null, handle: first.handle }, opening);
    await held.entered;
    expect(folders(dir)).toHaveLength(2);
    const releasing = c.releaseBranchPagePreview(first.handle, opening);
    const released = settled(releasing);
    await new Promise((r) => setTimeout(r, 20));
    expect(released.done).toBe(false);
    held.go();
    await releasing;
    expect(folders(dir)).toEqual([]);
    expect(pins()).toBe(0);
    expect(await refresh).toMatchObject({ ok: false, reason: 'preview-gone' });

    // Released, and the project closed, while it writes: the close waits for that write as well.
    const next = shown(await c.prepareBranchPagePreview({ source, page: null }, opening));
    await edit(s, [{ type: 'token.set', tokenId: 'color.background', value: '#d40004' }]);
    held = writes.hold();
    const late = c.prepareBranchPagePreview({ source, page: null, handle: next.handle }, opening);
    await held.entered;
    const letGo = c.releaseBranchPagePreview(next.handle, opening);
    const closing = c.close();
    const closed = settled(closing);
    await new Promise((r) => setTimeout(r, 20));
    expect(closed.done).toBe(false);
    held.go();
    await Promise.all([letGo, closing]);
    expect(await late).toMatchObject({ ok: false, reason: 'preview-gone' });
    expect(existsSync(isolated(dir)) ? readdirSync(isolated(dir)) : []).toEqual([]);
  });

  it('asks for a sweep as the editor lets go of a preview, and none as the project closes', async () => {
    const { c, dir, opening, s } = await opened();
    chat(dir, 'c_a');
    await s.ownBranch('c_a');
    await edit(s, [{ type: 'token.set', tokenId: 'color.background', value: '#a10001' }]);
    const source = { conversationId: 'c_a', at: 'head' } as const;
    const [one, two] = [
      shown(await c.prepareBranchPagePreview({ source, page: null }, opening)),
      shown(await c.prepareBranchPagePreview({ source, page: null }, opening))
    ];
    const unpin = vi.spyOn(s, 'unpinDesign');
    await c.releaseBranchPagePreview(one.handle, opening);
    expect(unpin.mock.calls.map(([, sweep]) => sweep)).toEqual([true]);
    unpin.mockClear();
    await c.close();
    expect(unpin.mock.calls.map(([, sweep]) => sweep)).toEqual([false]);
    expect(folders(dir)).toEqual([]);
    expect(two.key).not.toBe(one.key);
  });

  it('waits, as it lets go of a preview, for the files of a page it no longer has to go', async () => {
    const { c, dir, opening, s } = await opened();
    chat(dir, 'c_a');
    await s.ownBranch('c_a');
    await edit(s, [{ type: 'page.create', title: 'Team', route: '/team/' }]);
    const team = Object.values(s.state.pages).find((p) => p.route === '/team/')!.id;
    const source = { conversationId: 'c_a', at: 'head' } as const;
    const pins = () => (s as unknown as { designPins: Set<unknown> }).designPins.size;
    const made = shown(await c.prepareBranchPagePreview({ source, page: { pageId: team } }, opening));
    await edit(s, [{ type: 'page.remove', pageId: team }]);
    // The page went from the branch: what the handle showed is being removed when the handle is let go of.
    const held = writes.hold('remove');
    const missing = c.prepareBranchPagePreview({ source, page: { pageId: team }, handle: made.handle }, opening);
    await held.entered;
    let released = false;
    const releasing = c.releaseBranchPagePreview(made.handle, opening).then(() => (released = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(released).toBe(false);
    expect(folders(dir)).toEqual([made.key]);
    held.go();
    await releasing;
    expect(folders(dir)).toEqual([]);
    expect(pins()).toBe(0);
    expect(await missing).toMatchObject({ ok: false, reason: 'preview-gone' });
  });
});

describe('a branch preview request as the editor sends it (#5172)', () => {
  it('is kept only when well formed', () => {
    const handle = `b_${'a'.repeat(24)}`;
    for (const ok of [
      { source: { conversationId: 'c_a', at: 'head' }, page: null },
      { source: { conversationId: 'c_a', at: 'base' }, page: { pageId: 'pg_x' }, handle },
      { source: { stateRef: 'a'.repeat(64) }, page: { route: '/about/' } },
      // A page's ID has no length of its own.
      { source: { stateRef: 'a'.repeat(64) }, page: { pageId: 'p'.repeat(1000) } },
      { source: { stateRef: 'a'.repeat(64) }, page: { route: `/${'r'.repeat(1999)}` } }
    ])
      expect(branchPreviewRequest({ ...ok, extra: 1 })).toEqual(ok);
    for (const bad of [
      undefined,
      [],
      { source: { conversationId: 'c_a', at: 'head', stateRef: 'a'.repeat(64) }, page: null },
      { source: { conversationId: '', at: 'head' }, page: null },
      { source: { conversationId: 'c'.repeat(201), at: 'head' }, page: null },
      { source: { stateRef: 'a'.repeat(65) }, page: null },
      { source: { stateRef: 'a'.repeat(64) } },
      { source: { stateRef: 'a'.repeat(64) }, page: { pageId: 'pg_x', route: '/' } },
      { source: { stateRef: 'a'.repeat(64) }, page: { route: '' } },
      { source: { stateRef: 'a'.repeat(64), at: 'head' }, page: null },
      { source: { stateRef: 'a'.repeat(64), conversationId: 'c_a' }, page: null },
      { source: { stateRef: 'a'.repeat(64) }, page: { pageId: 'p'.repeat(1001) } },
      { source: { stateRef: 'a'.repeat(64) }, page: { route: `/${'r'.repeat(2000)}` } },
      { source: { stateRef: 'a'.repeat(64) }, page: { pageId: 7 } },
      { source: { stateRef: 'a'.repeat(64) }, page: null, handle: 'a'.repeat(24) },
      { source: { stateRef: 'a'.repeat(64) }, page: null, handle: `b_${'A'.repeat(24)}` }
    ])
      expect(branchPreviewRequest(bad)).toBeNull();
  });
});
