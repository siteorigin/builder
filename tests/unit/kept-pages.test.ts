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
  for (const end = Date.now() + ms; !ok() && Date.now() < end;) await sleep(10);
  expect(ok()).toBe(true);
};
/**
 * Every picture asked for has been taken, and what it kept written: a slow runner takes as long as it needs, so the
 * record is read once the work is done rather than after a set number of tries.
 */
const idle = (kept: KeptPages) => until(() => !kept.busy, 20_000);

/** A project folder whose files were last changed a minute ago. */
function folder(): string {
  const dir = made('so-kept-pages-');
  const old = new Date(Date.now() - 60_000);
  for (const [rel, text] of Object.entries({
    'siteorigin.project.json': '{}',
    'siteorigin/site.json': '{}',
    'src/routes/+page.svelte': '<h1>Home</h1>'
  })) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), text);
    utimesSync(join(dir, rel), old, old);
  }
  return dir;
}

const state = { pages: { home: { route: '/' }, about: { route: '/about/' } } } as unknown as ProjectState;
const home: KeptFrame = { pageId: 'home', route: '/', width: 1280, height: 760, scale: 1, dpr: 1, scheme: 'light' };
const about: KeptFrame = { ...home, pageId: 'about', route: '/about/' };

function setup(opts: { shoot?: (frame: KeptFrame, signal: AbortSignal) => Promise<KeptShot>; inputs?: KeptPagesHost['inputs'] } = {}) {
  const dir = folder();
  const store = new KeptPageStore(made('so-kept-store-'));
  // With no time to settle, its files' stats stand for their bytes once a moment has passed (statTrusted).
  const project: KeptProject = {
    dir,
    opening: `${dir}#1`,
    revision: 3,
    state,
    settleMs: 0,
    hashes: new Map(),
    docs: new Map([
      ['siteorigin.project.json', '{}'],
      ['siteorigin/site.json', '{}']
    ])
  };
  const live = {
    project: project as KeptProject | null,
    server: 'http://127.0.0.1:5173' as string | null,
    build: 'build-1',
    fingerprint: null as string | null
  };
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
      if (opts.inputs) return opts.inputs(d, hashes, settleMs);
      const taken = await takeInputs(d, { cache: hashes, settleMs });
      return taken && live.fingerprint ? { ...taken, fingerprint: live.fingerprint } : taken;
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
    await idle(kept);
    const r = await store.record(dir);
    expect(r?.page).toMatchObject({
      ...home,
      pixelWidth: 1280,
      pixelHeight: 760,
      token: createHash('sha256').update('picture of /').digest('hex')
    });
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
    // The second picture's record is written after it is taken: the folder is removed only once that is done.
    await idle(kept);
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
    await kept.flush(project.dir, 200);
    expect(Date.now() - began).toBeLessThan(1000);
    expect(signal!.aborted).toBe(true);
    expect(await store.record(dir)).toBeNull();
  });

  it('at close, takes the latest asked for after the one under way, within the same moment', async () => {
    let release: (() => void) | null = null;
    const s = setup({
      shoot: async (frame) => {
        if (frame.pageId === 'home') await new Promise<void>((r) => (release = r));
        return {
          ok: true,
          picture: Buffer.from(`picture of ${frame.route}`),
          format: 'png',
          pixelWidth: frame.width,
          pixelHeight: frame.height
        };
      }
    });
    s.kept.want(s.project.opening, home);
    await until(() => s.shots.length === 1);
    s.kept.want(s.project.opening, about);
    const closing = s.kept.flush(s.dir, 3000);
    await sleep(50);
    release!();
    await closing;
    expect(s.shots.map((x) => x.route)).toEqual(['/', '/about/']);
    expect((await s.store.record(s.dir))?.page.pageId).toBe('about');
  });

  it('keeps nothing while the documents on disk are not the ones the project holds (changed outside, not read in yet)', async () => {
    const s = setup();
    s.live.project = {
      ...s.project,
      docs: new Map([
        ['siteorigin.project.json', '{}'],
        ['siteorigin/site.json', '{"name":"Held"}']
      ])
    };
    s.kept.want(s.project.opening, home);
    await sleep(500);
    expect(s.shots.length).toBe(0);
    expect(await s.store.record(s.dir)).toBeNull();
  });

  it('keeps nothing when a file was changed and put back while the page was pictured', async () => {
    let calls = 0;
    const s = setup({
      inputs: async (d, hashes, settleMs) => {
        const taken = (await takeInputs(d, { cache: hashes, settleMs }))!;
        // The second pass finds the same bytes under another stat.
        if (++calls === 2) for (const input of Object.values(taken.inputs)) if (input.trusted) input.stamp = `${input.stamp}-again`;
        return taken;
      }
    });
    s.kept.want(s.project.opening, home);
    await until(() => s.shots.length === 1);
    await sleep(100);
    expect(await s.store.record(s.dir)).toBeNull();
  });

  it('takes the files’ stats again for the picture kept when they now stand for their bytes and did not', async () => {
    let calls = 0;
    const s = setup({
      inputs: async (d, hashes, settleMs) => {
        const taken = (await takeInputs(d, { cache: new Map(), settleMs }))!;
        // When the page was first pictured, its files had only just been written.
        if (++calls <= 2) for (const input of Object.values(taken.inputs)) input.trusted = false;
        void hashes;
        return taken;
      }
    });
    s.kept.want(s.project.opening, home);
    await until(() => s.shots.length === 1);
    await idle(s.kept);
    expect(Object.values((await s.store.record(s.dir))!.inputs).some((i) => i.trusted)).toBe(false);
    s.kept.want(s.project.opening, home);
    await idle(s.kept);
    // The same picture, with stats the next opening can trust.
    expect(s.shots.length).toBe(1);
    expect(
      Object.values((await s.store.record(s.dir))!.inputs)
        .filter((i) => i.hash !== '-')
        .every((i) => i.trusted)
    ).toBe(true);
  });

  it('keeps nothing for a project whose files cannot all be accounted for', async () => {
    const s = setup({ inputs: async () => null });
    s.kept.want(s.project.opening, home);
    await sleep(500);
    expect(s.shots.length).toBe(0);
  });

  it('keeps the page’s remembered element for its next opening, for the opening it is of only', async () => {
    const s = setup();
    s.kept.want(s.project.opening, home);
    await idle(s.kept);
    s.kept.place(`${s.dir}#0`, home, { key: 'home/x', fits: true });
    s.kept.place(s.project.opening, { ...home, pageId: 'gone' }, { key: 'gone/x', fits: true });
    await sleep(50);
    expect((await s.store.record(s.dir))?.page.place).toBeUndefined();
    s.kept.place(s.project.opening, home, { key: 'home/hero', fits: false });
    for (let i = 0; i < 50 && !(await s.store.record(s.dir))?.page.place; i++) await sleep(10);
    expect((await s.store.record(s.dir))?.page.place).toEqual({ key: 'home/hero', fits: false });
  });

  it('keeps the element measured before the first picture landed beside it, and none measured at another revision', async () => {
    const s = setup();
    // Measured first, then pictured: it goes beside the picture of the same revision and frame.
    s.kept.place(s.project.opening, home, { key: 'home/hero', fits: true });
    s.kept.want(s.project.opening, home);
    await s.kept.flush(s.dir, 3000);
    expect((await s.store.record(s.dir))?.page.place).toEqual({ key: 'home/hero', fits: true });
    // An edit since: what was measured before it is not the new picture's.
    const t = setup();
    t.kept.place(t.project.opening, home, { key: 'home/hero', fits: true });
    t.live.project = { ...t.project, revision: 4 };
    t.kept.want(t.project.opening, home);
    await t.kept.flush(t.dir, 3000);
    expect(await t.store.record(t.dir)).not.toBeNull();
    expect((await t.store.record(t.dir))?.page.place).toBeUndefined();
  });

  it('confirms the picture an opening shows against the project’s files once more, and finds a change made since', async () => {
    const s = setup();
    s.kept.want(s.project.opening, home);
    await s.kept.flush(s.dir, 3000);
    const token = (await s.store.record(s.dir))!.page.token;
    expect(await s.kept.confirm(s.dir, token, 0)).toBe(true);
    expect(await s.kept.confirm(s.dir, 'f'.repeat(64), 0)).toBe(false);
    writeFileSync(join(s.dir, 'src/routes/+page.svelte'), '<h1>Changed just now</h1>');
    expect(await s.kept.confirm(s.dir, token, 0)).toBe(false);
  });

  it('at close, begins at once a picture asked for and not yet begun', async () => {
    const { kept, project, shots, store, dir } = setup();
    kept.want(project.opening, home);
    await kept.flush(project.dir, 2000);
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
  const docs = new Map([
    ['siteorigin.project.json', '{}'],
    ['siteorigin/site.json', '{}']
  ]);
  async function kept() {
    const s = setup();
    s.kept.want(s.project.opening, home);
    await s.kept.flush(s.dir, 3000);
    expect(await s.store.record(s.dir)).not.toBeNull();
    return s;
  }

  it('is the picture kept, once its check is done and the files it was made from are the project’s still', async () => {
    const { kept: k, dir } = await kept();
    const run = k.check(dir, 0);
    await run;
    const hashes = new Map();
    expect(await k.taken(dir, hashes, docs)).toMatchObject(home);
    // Its files' hashes start the opening's own, so its first picture reads none of them again: each by its path and
    // the stat it stands for.
    const sha = (t: string) => createHash('sha256').update(t).digest('hex');
    expect(hashes.get(join(dir, 'siteorigin', 'site.json'))?.hash).toBe(sha('{}'));
    expect(hashes.get(join(dir, 'src', 'routes', '+page.svelte'))?.hash).toBe(sha('<h1>Home</h1>'));
    expect([...hashes.values()].every((h) => typeof h.stamp === 'string' && h.stamp.length > 0)).toBe(true);
    // Taken once: another opening checks again.
    expect(await k.taken(dir, new Map(), docs)).toBeNull();
  });

  it('is nothing while its check is still going: the opening never waits for it', async () => {
    const { kept: k, dir } = await kept();
    void k.check(dir, 0);
    expect(await k.taken(dir, new Map(), docs)).toBeNull();
  });

  it('is nothing once the project changed outside the app, or for another build', async () => {
    const changed = await kept();
    writeFileSync(join(changed.dir, 'src/routes/+page.svelte'), '<h1>Edited elsewhere</h1>');
    await changed.kept.check(changed.dir, 0);
    expect(await changed.kept.taken(changed.dir, new Map(), docs)).toBeNull();

    const rebuilt = await kept();
    rebuilt.live.build = 'build-2';
    await rebuilt.kept.check(rebuilt.dir, 0);
    expect(await rebuilt.kept.taken(rebuilt.dir, new Map(), docs)).toBeNull();
  });

  it('is checked afresh for an opening that comes long after an earlier check (a trust prompt, an open that failed)', async () => {
    const { kept: k, dir } = await kept();
    await k.check(dir, 0);
    writeFileSync(join(dir, 'src/routes/+page.svelte'), '<h1>Edited while the prompt was up</h1>');
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 5000);
    await k.check(dir, 0);
    expect(await k.taken(dir, new Map(), docs)).toBeNull();
  });

  it('is checked afresh once the project has closed: a check begun while it was open answers for nothing after', async () => {
    const { kept: k, dir } = await kept();
    await k.check(dir, 0);
    writeFileSync(join(dir, 'src/routes/+page.svelte'), '<h1>Edited before closing</h1>');
    k.stop();
    expect(await k.taken(dir, new Map(), docs)).toBeNull();
    await k.check(dir, 0);
    expect(await k.taken(dir, new Map(), docs)).toBeNull();
  });

  it('is nothing for documents the opening read that are not the files the check found (saved outside the app in between)', async () => {
    const { kept: k, dir } = await kept();
    await k.check(dir, 0);
    expect(
      await k.taken(
        dir,
        new Map(),
        new Map([
          ['siteorigin.project.json', '{}'],
          ['siteorigin/site.json', '{"name":"Saved meanwhile"}']
        ])
      )
    ).toBeNull();
  });

  it('is nothing for an opening that reached its project long after its check began (a close held up by its prompt)', async () => {
    const { kept: k, dir } = await kept();
    await k.check(dir, 0);
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 5000);
    expect(await k.taken(dir, new Map(), docs)).toBeNull();
  });

  it('keeps the check of a project opening while another closes', async () => {
    const { kept: k, dir } = await kept();
    await k.check(dir, 0);
    k.stop('/elsewhere');
    expect(await k.taken(dir, new Map(), docs)).toMatchObject(home);
  });

  it('hands the editor the picture’s bytes to decode while the project opens, checked or not', async () => {
    const { kept: k, dir } = await kept();
    const peeked = await k.peek(dir, 3000);
    expect(peeked?.bytes.toString()).toBe('picture of /');
    expect(peeked?.format).toBe('png');
    expect(await k.peek(join(dir, 'other'), 3000)).toBeNull();
  });

  it('hands over the bytes without beginning the check when asked not to (#3413), and begins it otherwise', async () => {
    const { kept: k, dir } = await kept();
    const check = vi.spyOn(k, 'check');
    expect((await k.peek(dir, 3000, { check: false }))?.bytes.toString()).toBe('picture of /');
    expect(check).not.toHaveBeenCalled();
    await k.peek(dir, 3000);
    expect(check).toHaveBeenCalledTimes(1);
  });
});
