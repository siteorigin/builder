/**
 * When a project's page is pictured for its next opening, and when the picture kept may be shown (#1766): the latest
 * page the editor shows, kept only when nothing changed while it was taken, let go of when the project closes, and
 * offered to the next opening only once checked against the project's files, never waited for.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KeptPages, type KeptPagesHost, type KeptProject } from '../../src/main/kept-pages';
import { KeptPageStore } from '../../src/main/kept-page-store';
import { takeInputs } from '../../src/main/kept-page-inputs';
import type { KeptShot } from '../../src/main/kept-page-shot';
import type { KeptFrame } from '../../src/shared/kept-page';
import type { ProjectState } from '../../src/shared/types';

const dirs: string[] = [];
const made = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};
afterEach(() => {
  vi.restoreAllMocks();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 3000) => {
  for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await sleep(10);
  expect(ok()).toBe(true);
};

/** A project folder whose files were last changed a minute ago. */
function folder(): string {
  const dir = made('so-kept-pages-');
  const old = new Date(Date.now() - 60_000);
  for (const [rel, text] of Object.entries({ 'siteorigin.project.json': '{}', 'siteorigin/site.json': '{}', 'src/routes/+page.svelte': '<h1>Home</h1>' })) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), text);
    utimesSync(join(dir, rel), old, old);
  }
  return dir;
}

const state = { pages: { home: { route: '/' }, about: { route: '/about/' } } } as unknown as ProjectState;
const home: KeptFrame = { pageId: 'home', route: '/', width: 1280, height: 760, scale: 1, scheme: 'light' };
const about: KeptFrame = { ...home, pageId: 'about', route: '/about/' };

function setup(opts: { shoot?: (frame: KeptFrame, signal: AbortSignal) => Promise<KeptShot> } = {}) {
  const dir = folder();
  const store = new KeptPageStore(made('so-kept-store-'));
  // With no time to settle, its files' stats stand for their bytes once a moment has passed (statTrusted).
  const project: KeptProject = { dir, opening: `${dir}#1`, revision: 3, state, settleMs: 0, hashes: new Map() };
  const live = { project: project as KeptProject | null, server: 'http://127.0.0.1:5173' as string | null, build: 'build-1', fingerprint: null as string | null };
  const shots: Array<{ route: string; frame: KeptFrame }> = [];
  const traced: string[] = [];
  const host: KeptPagesHost = {
    current: () => live.project,
    previewServer: () => live.server,
    settle: async () => true,
    shoot: async (_server, route, frame, signal) => {
      shots.push({ route, frame });
      if (opts.shoot) return opts.shoot(frame, signal);
      const picture = Buffer.from(`picture of ${route}`);
      return { ok: true, picture, format: 'png', pixelWidth: frame.width, pixelHeight: frame.height };
    },
    inputs: async (d, hashes, settleMs) => {
      const taken = await takeInputs(d, { cache: hashes, settleMs });
      return live.fingerprint ? { ...taken, fingerprint: live.fingerprint } : taken;
    },
    build: () => live.build,
    trace: (m) => traced.push(m)
  };
  const kept = new KeptPages(host, store);
  return { dir, store, project, live, shots, traced, kept };
}

describe('picturing the page the editor shows', () => {
  it('pictures the page asked for, and keeps it with what it was rendered from', async () => {
    const { kept, store, dir, project, shots } = setup();
    kept.want(project.opening, home);
    await until(() => shots.length === 1);
    for (let i = 0; i < 50 && !(await store.record(dir)); i++) await sleep(20);
    const r = await store.record(dir);
    expect(r?.page).toMatchObject({ ...home, pixelWidth: 1280, pixelHeight: 760, token: createHash('sha256').update('picture of /').digest('hex') });
    expect(r?.build).toBe('build-1');
    expect(Object.keys(r!.inputs)).toContain('siteorigin/site.json');
  });

  it('pictures only the latest of a quick run, and nothing for another opening or a page the project does not have at that address', async () => {
    const { kept, project, shots } = setup();
    kept.want(`${project.dir}#0`, home);
    kept.want(project.opening, { ...home, route: '/elsewhere/' });
    kept.want(project.opening, { ...home, pageId: 'gone' });
    kept.want(project.opening, home);
    kept.want(project.opening, about);
    await until(() => shots.length === 1);
    await sleep(400);
    expect(shots.map((s) => s.route)).toEqual(['/about/']);
  });

  it('pictures nothing again while the picture kept is of the page as it is, and again once it changed', async () => {
    const { kept, project, shots, live } = setup();
    kept.want(project.opening, home);
    await until(() => shots.length === 1);
    await sleep(100);
    kept.want(project.opening, home);
    await sleep(500);
    expect(shots.length).toBe(1);
    live.fingerprint = 'changed';
    kept.want(project.opening, home);
    await until(() => shots.length === 2);
  });

  it('keeps nothing when the project changed while it was pictured: an edit, its files, another opening, another preview', async () => {
    for (const change of ['revision', 'files', 'opening', 'server', 'closed'] as const) {
      const s = setup({
        shoot: async (frame) => {
          if (change === 'revision') s.live.project = { ...s.project, revision: 4 };
          if (change === 'files') s.live.fingerprint = 'moved on';
          if (change === 'opening') s.live.project = { ...s.project, opening: `${s.project.dir}#2` };
          if (change === 'server') s.live.server = 'http://127.0.0.1:5174';
          if (change === 'closed') s.live.project = null;
          return { ok: true, picture: Buffer.from('p'), format: 'png', pixelWidth: frame.width, pixelHeight: frame.height };
        }
      });
      s.kept.want(s.project.opening, home);
      await until(() => s.shots.length === 1);
      await sleep(100);
      expect(await s.store.record(s.dir), change).toBeNull();
    }
  });

  it('at close, gives the picture under way a moment, then lets it go', async () => {
    let signal: AbortSignal | null = null;
    const { kept, project, shots, store, dir } = setup({
      shoot: (_frame, sig) => {
        signal = sig;
        return new Promise<KeptShot>(() => undefined);
      }
    });
    kept.want(project.opening, home);
    await until(() => shots.length === 1);
    const began = Date.now();
    await kept.flush(200);
    expect(Date.now() - began).toBeLessThan(1000);
    expect(signal!.aborted).toBe(true);
    expect(await store.record(dir)).toBeNull();
  });

  it('at close, begins at once a picture asked for and not yet begun', async () => {
    const { kept, project, shots, store, dir } = setup();
    kept.want(project.opening, home);
    await kept.flush(2000);
    expect(shots.length).toBe(1);
    expect(await store.record(dir)).not.toBeNull();
    // Nothing more is pictured once closed.
    kept.want(project.opening, about);
    kept.stop();
    await sleep(400);
    expect(shots.length).toBe(1);
  });
});

describe('the picture an opening may show', () => {
  async function kept() {
    const s = setup();
    s.kept.want(s.project.opening, home);
    await s.kept.flush(3000);
    expect(await s.store.record(s.dir)).not.toBeNull();
    return s;
  }

  it('is the picture kept, once its check is done and the files it was made from are the project’s still', async () => {
    const { kept: k, dir } = await kept();
    const run = k.check(dir, 0);
    await run;
    const hashes = new Map();
    expect(await k.taken(dir, hashes)).toMatchObject(home);
    // Its files' hashes start the opening's own, so its first picture reads none of them again.
    expect(hashes.size).toBeGreaterThan(0);
    // Taken once: another opening checks again.
    expect(await k.taken(dir, new Map())).toBeNull();
  });

  it('is nothing while its check is still going: the opening never waits for it', async () => {
    const { kept: k, dir } = await kept();
    void k.check(dir, 0);
    expect(await k.taken(dir, new Map())).toBeNull();
  });

  it('is nothing once the project changed outside the app, or for another build', async () => {
    const changed = await kept();
    writeFileSync(join(changed.dir, 'src/routes/+page.svelte'), '<h1>Edited elsewhere</h1>');
    await changed.kept.check(changed.dir, 0);
    expect(await changed.kept.taken(changed.dir, new Map())).toBeNull();

    const rebuilt = await kept();
    rebuilt.live.build = 'build-2';
    await rebuilt.kept.check(rebuilt.dir, 0);
    expect(await rebuilt.kept.taken(rebuilt.dir, new Map())).toBeNull();
  });

  it('is checked afresh for an opening that comes long after an earlier check (a trust prompt, an open that failed)', async () => {
    const { kept: k, dir } = await kept();
    await k.check(dir, 0);
    writeFileSync(join(dir, 'src/routes/+page.svelte'), '<h1>Edited while the prompt was up</h1>');
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 5000);
    await k.check(dir, 0);
    expect(await k.taken(dir, new Map())).toBeNull();
  });

  it('is checked afresh once the project has closed: a check begun while it was open answers for nothing after', async () => {
    const { kept: k, dir } = await kept();
    await k.check(dir, 0);
    writeFileSync(join(dir, 'src/routes/+page.svelte'), '<h1>Edited before closing</h1>');
    k.stop();
    expect(await k.taken(dir, new Map())).toBeNull();
    await k.check(dir, 0);
    expect(await k.taken(dir, new Map())).toBeNull();
  });

  it('hands the editor the picture’s bytes to decode while the project opens, checked or not', async () => {
    const { kept: k, dir } = await kept();
    const peeked = await k.peek(dir, 3000);
    expect(peeked?.bytes.toString()).toBe('picture of /');
    expect(peeked?.format).toBe('png');
    expect(await k.peek(join(dir, 'other'), 3000)).toBeNull();
  });
});
