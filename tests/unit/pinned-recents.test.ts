/**
 * Recurring client projects kept on the Recent projects list (#259). A pinned project stays listed however many
 * others are opened after it, opening it again (through Open project…, say) pushes no other project off, and its pin
 * survives a restart, a rename of its site, a link to its folder, and its moved folder being found (#217). The newest
 * twenty unpinned projects rotate as before.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => env.userData, isPackaged: false } }));

type Settings = typeof import('../../src/main/settings');
const dirs: string[] = [];
let root = '';
let settings: Settings;

beforeEach(async () => {
  env.userData = realpathSync(mkdtempSync(join(tmpdir(), 'so-pin-userdata-')));
  root = realpathSync(mkdtempSync(join(tmpdir(), 'so-pin-sites-')));
  dirs.push(env.userData, root);
  vi.resetModules();
  settings = await import('../../src/main/settings');
});
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A project folder with a manifest, so its card is not shown as missing. */
function site(folder: string): string {
  const dir = join(root, folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'siteorigin.project.json'), '{}');
  return dir;
}
/** The project at `from`, listed there, moved to `to` while the app was not looking. */
function moveSite(from: string, to: string): string {
  const dir = join(root, to);
  mkdirSync(join(dir, '..'), { recursive: true });
  renameSync(join(root, from), dir);
  return dir;
}
const listed = async () => (await settings.recents()).map((r) => [r.name, r.pinned === true]);
const saved = () =>
  (
    JSON.parse(readFileSync(join(env.userData, 'settings.json'), 'utf8')) as {
      recents: Array<{ dir: string; name: string; openedAt: string; pinned?: unknown }>;
    }
  ).recents;
/** Twenty more client sites opened after the first, newest last. */
async function twentyMore() {
  for (let i = 1; i <= 20; i++) await settings.addRecent(site(`client-${i}`), `Client ${i}`, `client-${i}`);
}

describe('a pinned project on the Recent projects list (#259)', () => {
  it('teaches lookup only inside the isolated workspace and rejects a mixed list or a link out', async () => {
    env.userData = join(root, 'profile');
    mkdirSync(env.userData);
    const sites = join(root, 'workspace', 'SiteOrigin');
    const inside = site('workspace/SiteOrigin/welcome-0');
    const outside = site('outside');
    await settings.addRecent(inside, 'Fixture', 'ID');
    try {
      vi.stubEnv('SITEORIGIN_WELCOME_PROJECTS', undefined);
      expect(await settings.recentsToTeach()).toEqual([]);
      vi.stubEnv('SITEORIGIN_WELCOME_PROJECTS', sites);
      vi.stubEnv('SITEORIGIN_HOME', join(root, 'workspace'));
      vi.stubEnv('SITEORIGIN_USER_DATA', env.userData);
      vi.stubEnv('SITEORIGIN_HEADLESS', '1');
      expect(await settings.recentsToTeach()).toMatchObject([{ name: 'Fixture' }]);
      vi.stubEnv('SITEORIGIN_HEADLESS', '0');
      await expect(settings.recentsToTeach()).rejects.toThrow(/isolated/);
      vi.stubEnv('SITEORIGIN_HEADLESS', '1');
      renameSync(inside, inside + '-old');
      expect(await settings.recentsToTeach()).toMatchObject([{ name: 'Fixture', missing: true }]);
      symlinkSync(outside, inside, 'junction');
      await expect(settings.recentsToTeach()).rejects.toThrow(/Unexpected/);
      rmSync(inside);
      renameSync(inside + '-old', inside);
      await settings.addRecent(outside, 'Another project', 'other');
      await expect(settings.recentsToTeach()).rejects.toThrow(/Unexpected/);
      expect(await settings.recentsToFind()).toHaveLength(2);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('drops the oldest project once twenty more are opened, as before, unless it is pinned', async () => {
    const longstanding = site('longstanding-client');
    await settings.addRecent(longstanding, 'Longstanding client', 'plong');
    await twentyMore();
    expect((await settings.recents()).map((r) => r.dir)).not.toContain(longstanding);
    expect(await settings.recents()).toHaveLength(20);

    await settings.addRecent(longstanding, 'Longstanding client', 'plong');
    await settings.pinRecent(longstanding, true);
    await twentyMore();
    await settings.addRecent(site('client-21'), 'Client 21', 'client-21');
    const list = await settings.recents();
    // Twenty-one projects opened after it, and it is still listed, pinned, with the newest twenty of the rest.
    expect(list).toHaveLength(21);
    expect(list.filter((r) => r.pinned).map((r) => [r.dir, r.missing])).toEqual([[longstanding, false]]);
    expect(list.filter((r) => !r.pinned).map((r) => r.name)).toEqual([
      'Client 21',
      ...Array.from({ length: 19 }, (_, i) => `Client ${20 - i}`)
    ]);
    // The list itself stays newest first: the pin keeps the project, not a new place in the order.
    expect(list.map((r) => r.name)).toEqual([
      'Client 21',
      ...Array.from({ length: 19 }, (_, i) => `Client ${20 - i}`),
      'Longstanding client'
    ]);
  });

  it('pushes no other project off when a pinned one is opened again, and keeps it pinned', async () => {
    const longstanding = site('longstanding-client');
    await settings.addRecent(longstanding, 'Longstanding client', 'plong');
    await settings.pinRecent(longstanding, true);
    await twentyMore();
    const before = (await settings.recents()).filter((r) => !r.pinned).map((r) => r.dir);
    expect(before).toHaveLength(20);
    // Reopened through Open project… (the native picker): the same folder, listed again as the newest.
    await settings.addRecent(longstanding, 'Longstanding client', 'plong');
    const after = await settings.recents();
    expect(after.map((r) => [r.dir, r.pinned === true])).toEqual([[longstanding, true], ...before.map((d) => [d, false])]);
  });

  it('keeps the pin through a restart, a rename of the site, and the folder opened through a link', async () => {
    const longstanding = site('longstanding-client');
    await settings.addRecent(longstanding, 'Longstanding client', 'plong');
    await settings.pinRecent(longstanding, true);
    expect(saved()[0]).toMatchObject({ dir: longstanding, pinned: true });

    vi.resetModules();
    settings = await import('../../src/main/settings');
    await settings.renameRecent(longstanding, 'Longstanding Client Ltd');
    expect(saved().map((r) => [r.dir, r.name, r.pinned])).toEqual([[longstanding, 'Longstanding Client Ltd', true]]);
    const link = join(root, 'shortcut');
    symlinkSync(longstanding, link);
    await settings.addRecent(link, 'Longstanding Client Ltd', 'plong');
    expect((await settings.recents()).map((r) => [r.dir, r.name, r.pinned])).toEqual([[link, 'Longstanding Client Ltd', true]]);
  });

  it('keeps the pin when the moved folder of a pinned project takes over its missing entry, and not for another project', async () => {
    const gone = join(root, 'clients', 'mill-road');
    await settings.addRecent(gone, 'Mill Road', 'pmill');
    await settings.pinRecent(gone, true);
    await twentyMore();
    // Another project called Mill Road, chosen for the missing card, is listed as itself and leaves the card pinned.
    const other = site('another/mill-road');
    await settings.addRecent(other, 'Mill Road', 'pother', gone);
    let list = await settings.recents();
    expect(list.filter((r) => r.pinned).map((r) => [r.dir, r.missing])).toEqual([[gone, true]]);
    expect(list.find((r) => r.dir === other)?.pinned).toBeUndefined();
    // The same project, found in its new folder, takes the entry over with its pin.
    const moved = site('delivered/mill-road');
    await settings.addRecent(moved, 'Mill Road', 'pmill', gone);
    list = await settings.recents();
    expect(list.filter((r) => r.pinned).map((r) => [r.dir, r.missing])).toEqual([[moved, false]]);
    expect(list.map((r) => r.dir)).not.toContain(gone);
    expect(list.filter((r) => !r.pinned)).toHaveLength(20);
  });

  it('never lets a pinned entry use up a place the #217 rule keeps for a missing one', async () => {
    const at = (dir: string, name: string, pinned = false) => ({
      dir,
      name,
      openedAt: '2026-01-01T00:00:00.000Z',
      projectId: name,
      ...(pinned ? { pinned: true } : {})
    });
    const s = await settings.loadSettings();
    const gone = join(root, 'gone', 'mill-road');
    const pinnedDir = site('pinned');
    const others = Array.from({ length: 19 }, (_, i) => site(`u${i + 1}`));
    // A pinned project among the newest, and Mill Road, missing, the last of twenty unpinned.
    s.recents = [
      at(others[0], 'U1'),
      at(pinnedDir, 'Pinned', true),
      ...others.slice(1).map((d, i) => at(d, `U${i + 2}`)),
      at(gone, 'Mill Road')
    ];
    // Another project opened for Mill Road takes the place of the oldest other one only.
    const other = site('other/mill-road');
    await settings.addRecent(other, 'Mill Road', 'pother', gone);
    expect(s.recents.map((r) => r.dir)).toEqual([other, others[0], pinnedDir, ...others.slice(1, 18), gone]);
  });

  it('takes no project off when a pinned one is opened while an unpin has left more than twenty', async () => {
    const [older, newer] = [site('older-client'), site('newer-client')];
    for (const [dir, name] of [
      [older, 'Older client'],
      [newer, 'Newer client']
    ]) {
      await settings.addRecent(dir, name, name);
      await settings.pinRecent(dir, true);
    }
    await twentyMore();
    await settings.pinRecent(older, false);
    const ordinary = (await settings.recents()).filter((r) => !r.pinned).map((r) => r.dir);
    expect(ordinary).toHaveLength(21);
    await settings.addRecent(newer, 'Newer client', 'Newer client');
    expect((await settings.recents()).map((r) => [r.dir, r.pinned === true])).toEqual([[newer, true], ...ordinary.map((d) => [d, false])]);
  });

  it('leaves one pinned entry when a pinned project’s moved folder is found where a link already listed it', async () => {
    const gone = site('clients/mill-road');
    await settings.addRecent(gone, 'Mill Road', 'pmill');
    await settings.pinRecent(gone, true);
    const moved = moveSite('clients/mill-road', 'delivered/mill-road');
    const link = join(root, 'link-to-mill-road');
    symlinkSync(moved, link);
    await settings.addRecent(link, 'Mill Road', 'pmill');
    await settings.addRecent(moved, 'Mill Road', 'pmill', gone);
    expect((await settings.recents()).map((r) => [r.dir, r.pinned === true, r.missing])).toEqual([[moved, true, false]]);
  });

  it('keeps the pin of a link that was pinned when its project’s missing entry, not pinned, is found through it', async () => {
    const gone = site('clients/mill-road');
    await settings.addRecent(gone, 'Mill Road', 'pmill');
    const moved = moveSite('clients/mill-road', 'delivered/mill-road');
    const link = join(root, 'link-to-mill-road');
    symlinkSync(moved, link);
    await settings.addRecent(link, 'Mill Road', 'pmill');
    await settings.pinRecent(link, true);
    await settings.addRecent(moved, 'Mill Road', 'pmill', gone);
    expect((await settings.recents()).map((r) => [r.dir, r.pinned === true])).toEqual([[moved, true]]);
  });

  it('gives no pin to another project put in a pinned project’s old folder', async () => {
    const folder = join(root, 'clients', 'site');
    const at = (projectId?: string) => ({
      dir: folder,
      name: 'Site',
      openedAt: '2026-01-01T00:00:00.000Z',
      pinned: true,
      ...(projectId ? { projectId } : {})
    });
    const s = await settings.loadSettings();
    s.recents = [at('pold')];
    site('clients/site');
    await settings.addRecent(folder, 'New client', 'pnew');
    expect((await settings.recents()).map((r) => [r.name, r.pinned === true])).toEqual([['New client', false]]);
    // A pin goes only with its own project's ID: an entry with none, or an empty one, gives none (#4312).
    for (const unnamed of [at(), { ...at(), projectId: '' }]) {
      s.recents = [unnamed];
      await settings.addRecent(folder, 'New client', 'pnew');
      expect((await settings.recents()).map((r) => [r.name, r.pinned === true])).toEqual([['New client', false]]);
    }
  });

  it('writes a pin again when its first write failed, and answers only once it is on disk', async (ctx) => {
    const longstanding = site('longstanding-client');
    await settings.addRecent(longstanding, 'Longstanding client', 'plong');
    chmodSync(env.userData, 0o500);
    let failed = false;
    try {
      await settings.pinRecent(longstanding, true);
    } catch {
      failed = true;
    } finally {
      chmodSync(env.userData, 0o755);
    }
    // Only where the folder really refuses the write (not for an administrator, nor on Windows).
    if (!failed) return ctx.skip();
    expect(saved()[0]).not.toHaveProperty('pinned');
    // The list says what is saved, so the same request is made again.
    expect(await listed()).toEqual([['Longstanding client', false]]);
    expect(await settings.pinRecent(longstanding, true)).toBe(true);
    expect(saved()[0]).toMatchObject({ dir: longstanding, pinned: true });
  });

  it('unpins a project into its place by when it was opened, where newer projects rotate it off', async () => {
    const longstanding = site('longstanding-client');
    await settings.addRecent(longstanding, 'Longstanding client', 'plong');
    await settings.pinRecent(longstanding, true);
    await twentyMore();
    const openedAt = saved().find((r) => r.dir === longstanding)?.openedAt;
    await settings.pinRecent(longstanding, false);
    expect(saved().find((r) => r.dir === longstanding)).not.toHaveProperty('pinned');
    expect(saved().find((r) => r.dir === longstanding)?.openedAt).toBe(openedAt);
    // Unpinning takes nothing off at once...
    expect((await settings.recents()).at(-1)).toMatchObject({ dir: longstanding });
    expect(await settings.recents()).toHaveLength(21);
    // ...and the next opening keeps the newest twenty.
    await settings.addRecent(site('client-21'), 'Client 21', 'client-21');
    expect((await settings.recents()).map((r) => r.dir)).not.toContain(longstanding);
    expect(await settings.recents()).toHaveLength(20);
  });

  it('pins only a listed folder, removes a pinned one on its own, and reads a hand-edited pin as none', async () => {
    const longstanding = site('longstanding-client');
    expect(await settings.pinRecent(longstanding, true)).toBe(false);
    expect(await settings.recents()).toEqual([]);
    const other = site('other-client');
    await settings.addRecent(other, 'Other client', 'pother');
    await settings.addRecent(longstanding, 'Longstanding client', 'plong');
    expect(await settings.pinRecent(longstanding, true)).toBe(true);
    await settings.removeRecent(longstanding);
    expect(await listed()).toEqual([['Other client', false]]);

    const odd = site('odd');
    writeFileSync(
      join(env.userData, 'settings.json'),
      JSON.stringify({ recents: [{ dir: odd, name: 'Odd', openedAt: '2026-01-01T00:00:00.000Z', pinned: 'yes' }] })
    );
    vi.resetModules();
    settings = await import('../../src/main/settings');
    expect(await listed()).toEqual([['Odd', false]]);
    expect(await settings.recents()).toEqual([expect.not.objectContaining({ pinned: expect.anything() })]);
  });
});

describe('the menus that list the recent projects (#4146)', () => {
  it('hear of every change to the list, wherever it was made, and nothing else', async () => {
    const a = site('alpha');
    const b = site('beta');
    await settings.addRecent(a, 'Alpha', 'pa');
    let heard = 0;
    const stop = settings.onRecentsChanged(() => heard++);
    await settings.addRecent(b, 'Beta', 'pb');
    expect(heard).toBe(1);
    await settings.pinRecent(a, true);
    expect(heard).toBe(2);
    // A rename made in the project (lifecycle's renameRecent), and the same name again, which changes nothing.
    await settings.renameRecent(b, 'Beta Studio');
    expect(heard).toBe(3);
    await settings.renameRecent(b, 'Beta Studio');
    expect(heard).toBe(3);
    await settings.removeRecent(a);
    expect(heard).toBe(4);
    // Another setting saved leaves the list as it was.
    await settings.rememberProjectParent(root);
    expect(heard).toBe(4);
    expect(await settings.recentChoices()).toEqual([{ dir: b, name: 'Beta Studio', missing: false }]);
    stop();
    await settings.addRecent(a, 'Alpha', 'pa');
    expect(heard).toBe(4);
  });

  it('show a folder on a share that stops answering as unavailable, asking it once however often they look', async () => {
    const a = site('alpha');
    await settings.addRecent(a, 'Alpha', 'pa');
    const { promises } = await import('node:fs');
    const access = vi.spyOn(promises, 'access').mockImplementation(() => new Promise<void>(() => undefined));
    try {
      const [first, second] = await Promise.all([settings.recentChoices(), settings.recentUnavailable(a)]);
      expect(first).toEqual([{ dir: a, name: 'Alpha', missing: true }]);
      expect(second).toBe(true);
      expect(access).toHaveBeenCalledTimes(1);
    } finally {
      access.mockRestore();
    }
  }, 10_000);

  it('hear of a folder that answered too slowly once it answers that it is there, and ask it again next time', async () => {
    const a = site('alpha');
    await settings.addRecent(a, 'Alpha', 'pa');
    const { promises } = await import('node:fs');
    const answers: Array<() => void> = [];
    const access = vi.spyOn(promises, 'access').mockImplementation(() => new Promise<void>((done) => answers.push(done)));
    try {
      const found: string[] = [];
      settings.onRecentFound((dir) => found.push(dir));
      // A slow disk: the check outlasts the wait, so the entry is shown unavailable for now, and a second look joins it.
      const [first, second] = await Promise.all([settings.recentChoices(), settings.recentUnavailable(a)]);
      expect(first).toEqual([{ dir: a, name: 'Alpha', missing: true }]);
      expect(second).toBe(true);
      expect(found).toEqual([]);
      answers[0]();
      // Once it answers, the menus hear of it, once, however many were waiting.
      await vi.waitFor(() => expect(found).toEqual([a]));
      // Nothing is kept: the next look asks the folder again, and an answer in time is not news.
      const next = settings.recentUnavailable(a);
      expect(access).toHaveBeenCalledTimes(2);
      answers[1]();
      expect(await next).toBe(false);
      await new Promise((r) => setTimeout(r, 20));
      expect(found).toEqual([a]);
    } finally {
      access.mockRestore();
    }
  }, 10_000);

  it('say nothing of a folder that answered too slowly that its project has gone, or that left the list meanwhile', async () => {
    const a = site('alpha');
    const b = site('beta');
    await settings.addRecent(a, 'Alpha', 'pa');
    await settings.addRecent(b, 'Beta', 'pb');
    const { promises } = await import('node:fs');
    const pending = new Map<string, { done: () => void; fail: (e: Error) => void }>();
    const access = vi
      .spyOn(promises, 'access')
      .mockImplementation((path) => new Promise<void>((done, fail) => pending.set(String(path), { done, fail })));
    try {
      const found: string[] = [];
      settings.onRecentFound((dir) => found.push(dir));
      expect(await settings.recentChoices()).toEqual([
        { dir: b, name: 'Beta', missing: true },
        { dir: a, name: 'Alpha', missing: true }
      ]);
      pending.get(join(a, 'siteorigin.project.json'))?.fail(new Error('ENOENT'));
      await settings.removeRecent(b);
      pending.get(join(b, 'siteorigin.project.json'))?.done();
      await new Promise((r) => setTimeout(r, 50));
      expect(found).toEqual([]);
      // The gone folder's check has ended: the next look asks again, and finds it back.
      access.mockImplementation(() => Promise.resolve());
      expect(await settings.recentUnavailable(a)).toBe(false);
    } finally {
      access.mockRestore();
    }
  }, 10_000);

  it('list a project whose folder has gone, or no longer holds it, as missing, with nothing a card alone reads', async () => {
    const a = site('alpha');
    const b = site('beta');
    await settings.addRecent(a, 'Alpha', 'pa');
    await settings.addRecent(b, 'Beta', 'pb');
    await settings.pinRecent(a, true);
    rmSync(a, { recursive: true, force: true });
    // The folder is still there, without its project.
    rmSync(join(b, 'siteorigin.project.json'));
    expect(await settings.recentChoices()).toEqual([
      { dir: b, name: 'Beta', missing: true },
      { dir: a, name: 'Alpha', pinned: true, missing: true }
    ]);
  });
});
