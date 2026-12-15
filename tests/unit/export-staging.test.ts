/**
 * An export's staging folder (userData/build-staging/export-*): removing it never takes the place of what the export
 * says. On Windows a file the build had open, such as a native module it loaded, can refuse removal for a while after
 * the build has gone, and that refusal replaced a failed build's own report with "The export could not be completed".
 */
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  promises as fsp,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({
  userData: '',
  pick: null as null | (() => Promise<string>),
  build: { ok: true } as { ok: boolean; error?: string },
  /** Whether the build's worker is gone when the build settles, and the real copy of the tools is made. */
  tools: { real: false, exited: false },
  /** The website tools' package.json as each build found it in its staging folder (its inode). */
  builtWith: [] as bigint[],
  /** What each build was given to build with, and whether its staging folder held a .env (#3041). */
  builds: [] as Array<{ publicEnv?: Record<string, string>; dotenv: boolean }>,
  /** Where each build's tools were, as the contract said while it ran, and how its staging folder reached Vite (#3824). */
  ranOn: [] as Array<{ dir: string; root: string; vite: string | null; linked: boolean }>,
  /** Whether the tools kept outside the project are those of the lock its staged copy holds (#3826), and the copies asked about. */
  copyServed: true,
  copiesAsked: [] as string[]
}));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {
    showOpenDialog: async () => (env.pick ? { canceled: false, filePaths: [await env.pick()] } : { canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true })
  },
  utilityProcess: { fork: () => undefined }
}));
/** Every file under `dir`, as forward-slash paths relative to it. */
const filesIn = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => relative(dir, join(e.parentPath, e.name)).split('\\').join('/'))
    : [];
// The website build, without SvelteKit: it fails as the test says, or writes each page module as the HTML file a static
// host serves at its address, with static/ copied as it is (as draft-export.test.ts builds).
vi.mock('../../src/main/runtime/manager', async (original) => ({
  ...(await original<typeof import('../../src/main/runtime/manager')>()),
  // The project's website tools are set up, so the website is built (#1395).
  dependenciesReady: async () => true,
  copyServed: async (copy: string) => (env.copiesAsked.push(copy), env.copyServed),
  buildProject: async (dir: string, _signal?: AbortSignal, options?: { publicEnv?: Record<string, string> }) => {
    env.builds.push({ ...(options?.publicEnv ? { publicEnv: options.publicEnv } : {}), dotenv: existsSync(join(dir, '.env')) });
    const { toolsRun } = await import('../../src/main/runtime/project-tools');
    const vite = join(dir, 'node_modules/vite');
    env.ranOn.push({
      dir,
      root: toolsRun(dir).root,
      vite: existsSync(vite) ? realpathSync(join(vite, 'package.json')) : null,
      linked: existsSync(vite) && lstatSync(vite).isSymbolicLink()
    });
    if (env.tools.real) env.builtWith.push(lstatSync(join(dir, 'node_modules/vite/package.json'), { bigint: true }).ino);
    if (!env.build.ok) return { ...env.build, logs: [], exited: env.tools.exited };
    const out = join(dir, 'build');
    if (existsSync(join(dir, 'static'))) cpSync(join(dir, 'static'), out, { recursive: true });
    for (const f of filesIn(join(dir, 'src/routes')).filter((f) => f.endsWith('+page.svelte'))) {
      const html = dirname(f).endsWith('.html') ? join(out, dirname(f)) : join(out, dirname(f), 'index.html');
      mkdirSync(dirname(html), { recursive: true });
      writeFileSync(html, readFileSync(join(dir, 'src/routes', f), 'utf8'));
    }
    return { ok: true, logs: [], exited: env.tools.exited };
  }
}));
vi.mock('../../src/main/runtime/stage', async (original) => {
  const stage = await original<typeof import('../../src/main/runtime/stage')>();
  class KeptTools extends stage.KeptTools {
    override take(...args: Parameters<InstanceType<typeof stage.KeptTools>['take']>) {
      return env.tools.real ? super.take(...args) : Promise.resolve({ keep: async () => undefined });
    }
  }
  return { ...stage, KeptTools };
});

const { Controller } = await import('../../src/main/controller');
const { placeTools, toolsLocation } = await import('../../src/main/runtime/project-tools');
const { EXTERNAL_TOOLS_UNSET } = await import('../../src/main/runtime/manager');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-staging-${name}-`)));
  dirs.push(d);
  return d;
};
const staged = () => readdirSync(join(env.userData, 'build-staging')).filter((n) => n.startsWith('export-'));

beforeEach(() => {
  env.userData = temp('userdata');
  env.pick = null;
  env.build = { ok: true };
  env.tools = { real: false, exited: false };
  env.builtWith = [];
  env.builds = [];
  env.ranOn = [];
  env.copiesAsked = [];
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function openProject(tools = false, setUp?: (dir: string, state: ReturnType<typeof createStarterState>) => void) {
  const dir = temp('project');
  const state = createStarterState('business', 'Bookshop', false);
  setUp?.(dir, state);
  await (await ProjectSession.create(dir, state)).close();
  if (tools) {
    mkdirSync(join(dir, 'node_modules/vite'), { recursive: true });
    writeFileSync(join(dir, 'node_modules/vite/package.json'), '{"name":"vite"}');
  }
  const c = new Controller(() => null);
  c.send = () => undefined;
  partOf(c, 'runtime').startRuntime = async () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  return c;
}

/** Make every removal of a staging folder fail as Windows does while a native module the build loaded is still held. */
function stagingRefusesRemoval() {
  const rm = fsp.rm.bind(fsp);
  return vi.spyOn(fsp, 'rm').mockImplementation(async (path, opts) => {
    if (/build-staging[\\/]export-[^\\/]+$/.test(String(path)))
      throw Object.assign(
        new Error(
          `EPERM: operation not permitted, unlink '${path}\\node_modules\\lightningcss-win32-x64-msvc\\lightningcss.win32-x64-msvc.node'`
        ),
        { code: 'EPERM' }
      );
    return rm(path, opts);
  });
}

describe('an export’s staging folder', () => {
  it('cannot hide why a build failed when it cannot be removed, and is swept before the next export', async () => {
    const c = await openProject();
    env.pick = async () => temp('out');
    env.build = { ok: false, error: 'The opening hours widget could not read its hours' };
    const refusal = stagingRefusesRemoval();
    const failed = await c.exportStatic('folder');
    expect(failed.ok).toBe(false);
    expect(failed.message).toMatch(/production build failed/i);
    expect(failed.message).not.toMatch(/could not be completed|EPERM/);
    expect(staged()).toHaveLength(1);

    // Once the file is let go, the next export removes what the last one left, and its own staging too.
    refusal.mockRestore();
    env.build = { ok: true };
    const done = await c.exportStatic('folder');
    expect(done.ok).toBe(true);
    expect(staged()).toEqual([]);
  });

  it('keeps the build’s copy of the website tools for the next export, once the build has gone', async () => {
    const c = await openProject(true);
    // The tools were installed long ago: their stamps have settled.
    (c as unknown as { session: { settleMs: number } }).session.settleMs = 0;
    await new Promise((r) => setTimeout(r, 30));
    env.pick = async () => temp('out');
    env.tools = { real: true, exited: true };
    const kept = join(env.userData, 'build-staging', 'tools', 'node_modules', 'vite', 'package.json');
    expect((await c.exportStatic('folder')).ok).toBe(true);
    expect(staged()).toEqual([]);
    expect(existsSync(kept)).toBe(true);
    expect((await c.exportStatic('folder')).ok).toBe(true);
    expect(staged()).toEqual([]);
    // The second build ran from the first's copy: the same file, not a new copy of the project's.
    expect(env.builtWith).toHaveLength(2);
    expect(env.builtWith[1]).toBe(env.builtWith[0]);
    expect(lstatSync(kept, { bigint: true }).ino).toBe(env.builtWith[0]);

    // A build whose worker may still be running keeps nothing: its copy goes with its staging folder.
    env.tools.exited = false;
    env.build = { ok: false, error: 'It broke' };
    expect((await c.exportStatic('folder')).ok).toBe(false);
    expect(env.builtWith[2]).toBe(env.builtWith[0]);
    expect(staged()).toEqual([]);
    expect(existsSync(kept)).toBe(false);
  });

  it('builds a project whose website tools are kept outside it on links to them, copying and keeping none (#3824)', async () => {
    const c = await openProject();
    const dir = (c as unknown as { session: { dir: string } }).session.dir;
    const tools = temp('website tools');
    writeFileSync(join(tools, 'package.json'), '{}');
    mkdirSync(join(tools, 'node_modules/vite'), { recursive: true });
    writeFileSync(join(tools, 'node_modules/vite/package.json'), '{"name":"vite"}');
    const release = placeTools(dir, tools);
    try {
      env.pick = async () => temp('out');
      env.tools = { real: true, exited: true };
      expect((await c.exportStatic('folder')).ok).toBe(true);
      expect(env.ranOn).toEqual([
        {
          dir: expect.stringContaining('build-staging'),
          root: tools,
          vite: realpathSync(join(tools, 'node_modules/vite/package.json')),
          linked: true
        }
      ]);
      // Nothing was copied to keep for the next export, the install is as it was, and the staging folder went.
      expect(existsSync(join(env.userData, 'build-staging', 'tools'))).toBe(false);
      expect(readdirSync(join(tools, 'node_modules'))).toEqual(['vite']);
      expect(staged()).toEqual([]);
      // Its copy is no longer served by them once the export is over.
      expect(toolsLocation(env.ranOn[0].dir).placement).toBe('project');
      // Asked of the staged copy, whose lock is the one the build is made with.
      expect(env.copiesAsked).toEqual([env.ranOn[0].dir]);
    } finally {
      release();
    }
  });

  it('builds away from a # in the profile and copies the verified tools instead of resolving links back into it', async () => {
    env.userData = temp('Zoë #1');
    const c = await openProject();
    const dir = (c as unknown as { session: { dir: string } }).session.dir;
    const tools = join(env.userData, 'website-tools');
    mkdirSync(join(tools, 'node_modules/vite'), { recursive: true });
    writeFileSync(join(tools, 'node_modules/vite/package.json'), '{"name":"vite"}');
    const release = placeTools(dir, tools);
    try {
      env.pick = async () => temp('out');
      env.tools = { real: true, exited: true };
      expect((await c.exportStatic('folder')).ok).toBe(true);
      const [run] = env.ranOn;
      expect(env.copiesAsked).toEqual([run.dir]);
      expect(run.dir).not.toContain('#');
      expect(run.root).toBe(run.dir);
      expect(run.linked).toBe(false);
      expect(run.vite).toBeTruthy();
      expect(run.vite).not.toContain('#');
      expect(existsSync(dirname(run.dir))).toBe(false);
      expect(toolsLocation(dir).root).toBe(tools);
    } finally {
      release();
    }
  });

  it('uses a second temporary folder for the build when the profile and default temporary folder contain #', async () => {
    const c = await openProject();
    const out = temp('out');
    env.pick = async () => out;
    env.userData = temp('profile #2');
    const spare = temp('temporary');
    try {
      vi.stubEnv('TMPDIR', env.userData);
      vi.stubEnv('TEMP', env.userData);
      vi.stubEnv('TMP', spare);
      expect((await c.exportStatic('folder')).ok).toBe(true);
      expect(dirname(dirname(env.ranOn[0].dir))).toBe(spare);
      expect(readdirSync(spare)).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.runIf(process.platform === 'win32')('allows for the project subfolder when choosing a short Windows build path', async () => {
    const c = await openProject();
    env.pick = async () => temp('out');
    const root = temp('profile');
    env.userData = join(root, 'x'.repeat(224 - root.length));
    // The build folder fits by itself, but Windows cannot start a worker in its project subfolder.
    const prefix = join(env.userData, 'build-staging', 'export-XXXXXX');
    expect(prefix.length).toBeLessThan(259);
    expect(join(prefix, 'project').length).toBeGreaterThanOrEqual(259);
    expect((await c.exportStatic('folder')).ok).toBe(true);
    expect(env.ranOn[0].dir.length).toBeLessThan(259);
    expect(existsSync(dirname(env.ranOn[0].dir))).toBe(false);
  });

  it('builds nothing on tools kept outside the project that are not those of the lock its staged copy holds (#3826)', async () => {
    const c = await openProject();
    const dir = (c as unknown as { session: { dir: string } }).session.dir;
    const tools = temp('website tools');
    mkdirSync(join(tools, 'node_modules/vite'), { recursive: true });
    const release = placeTools(dir, tools);
    try {
      env.pick = async () => temp('out');
      env.copyServed = false;
      const result = await c.exportStatic('folder');
      expect(result.ok).toBe(false);
      expect(result.warnings).toContain(EXTERNAL_TOOLS_UNSET);
      expect(env.ranOn).toEqual([]);
      expect(staged()).toEqual([]);
    } finally {
      env.copyServed = true;
      release();
    }
  });

  it('builds a static website with its declared public variables from .env, and no other value (#3041)', async () => {
    const declare = (dir: string) => {
      mkdirSync(join(dir, 'src'), { recursive: true });
      writeFileSync(
        join(dir, 'src/env-names.json'),
        JSON.stringify(['CRM_KEY', 'PUBLIC_MAP_KEY', 'PUBLIC_FEED_URL', 'PUBLIC_MADE', 'PUBLIC_EMPTY'])
      );
      writeFileSync(
        join(dir, '.env'),
        'CRM_KEY=sk_live_secret\nPUBLIC_MAP_KEY=pk_123\nPUBLIC_EMPTY=\nPUBLIC_UNDECLARED=nope\nPUBLIC_MADE=${CRM_KEY}\n',
        { mode: 0o600 }
      );
    };
    const c = await openProject(false, declare);
    env.pick = async () => temp('out');
    const done = await c.exportStatic('folder');
    expect(done, done.message).toMatchObject({ ok: true });
    // Only the declared public ones .env sets as they are: never a private value, an undeclared name, or a value made
    // from another variable (here a private one). The copy built has no .env of its own.
    expect(env.builds).toEqual([{ publicEnv: { PUBLIC_MAP_KEY: 'pk_123', PUBLIC_EMPTY: '' }, dotenv: false }]);
    // The export says which went out without a value, and where to set them.
    const notes = done.ok ? (done.notes ?? []) : [];
    const note = notes.find((n) => n.message.includes('PUBLIC_FEED_URL'));
    expect(note).toEqual({
      message: expect.stringContaining('PUBLIC_FEED_URL and PUBLIC_MADE have no value in .env on this computer'),
      destination: { kind: 'siteSection', section: 'site-endpoints' }
    });
    expect(note?.message).toContain('then export again');
    expect(JSON.stringify(done)).not.toContain('sk_live_secret');

    // A Node.js server reads them where it runs: its build is given none.
    env.builds = [];
    const node = await openProject(false, (dir, state) => {
      declare(dir);
      state.site.deployTarget = 'node';
    });
    await node.exportStatic('folder');
    expect(env.builds).toEqual([{ publicEnv: {}, dotenv: false }]);

    // The whole site can't be built without knowing them: a .env that can't be read stops the export, which says why.
    const unreadable = (dir: string) => {
      mkdirSync(join(dir, 'src'), { recursive: true });
      writeFileSync(join(dir, 'src/env-names.json'), JSON.stringify(['PUBLIC_MAP_KEY']));
      mkdirSync(join(dir, '.env'));
    };
    env.builds = [];
    const refused = await (await openProject(false, unreadable)).exportStatic('folder');
    expect(refused).toMatchObject({
      ok: false,
      message: expect.stringContaining('The website’s public variables could not be read from this project’s .env, so it wasn’t built.')
    });
    expect(env.builds).toEqual([]);
    // Held (Maintenance, #2616), the website is its holding page alone, which reads none of them: the same .env stops
    // nothing, and none is said to be missing. (The stand-in build writes no holding page, which the export looks for.)
    const held = await openProject(false, (dir, state) => {
      unreadable(dir);
      state.site.visibility = 'maintenance';
    });
    const heldDone = await held.exportStatic('folder');
    expect(env.builds).toEqual([{ publicEnv: {}, dotenv: false }]);
    expect(JSON.stringify(heldDone)).not.toMatch(/PUBLIC_MAP_KEY|public variables/);
    // Those .env does give are still given, for declarations of the project's own that need them as it builds.
    env.builds = [];
    const heldSet = await openProject(false, (dir, state) => {
      declare(dir);
      state.site.visibility = 'maintenance';
    });
    const heldSetDone = await heldSet.exportStatic('folder');
    expect(env.builds).toEqual([{ publicEnv: { PUBLIC_MAP_KEY: 'pk_123', PUBLIC_EMPTY: '' }, dotenv: false }]);
    expect(JSON.stringify(heldSetDone)).not.toContain('PUBLIC_FEED_URL');
  });

  it('is removed when the export ends, whether it worked or not', async () => {
    const c = await openProject();
    env.pick = async () => temp('out');
    const ok = await c.exportStatic('folder');
    expect(ok, ok.message).toMatchObject({ ok: true });
    expect(staged()).toEqual([]);
    env.build = { ok: false, error: 'It broke' };
    expect((await c.exportStatic('folder')).ok).toBe(false);
    expect(staged()).toEqual([]);
  });
});
