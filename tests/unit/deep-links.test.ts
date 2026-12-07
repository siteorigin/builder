import { describe, expect, it, vi } from 'vitest';
import type { DeepLinkOutcome, DeepLinkPrompt } from '../../src/shared/deep-link';
import { COOLDOWN_MS, createDeepLinks, linkInArgs, type RepoLink } from '../../src/main/deep-links';

type Win = { id: number };

const FOLDER = 'siteorigin://open?folder=%2FUsers%2Fsam%2Fbakery';
const REPO = `siteorigin://open?repo=${encodeURIComponent('https://github.com/siteorigin/bakery.git')}&branch=main&path=site&page=%2Fabout`;

/**
 * A router over a fake window and a fake clock. Every prompt sent, folder opened and clone started is recorded; a clone
 * runs until the test settles it, and says when it was called off.
 */
function setup({
  window = { id: 1 } as Win | null,
  // How a clone answers being called off: at once, or only when the test settles it (still stopping meanwhile).
  settleOnAbort = true,
  destination = async (name: string) => `/Users/sam/SiteOrigin/${name}`,
  destinationTimeoutMs = undefined as number | undefined,
  openFolder = async (folder: string): Promise<DeepLinkOutcome> => ({ ok: true, dir: folder })
} = {}) {
  const state = { window, opens: 0, now: 0 };
  const sent: DeepLinkPrompt[] = [];
  const folders: string[] = [];
  const clones: Array<{ link: RepoLink; destination: string; signal: AbortSignal; settle: (o: DeepLinkOutcome) => void }> = [];
  const router = createDeepLinks<Win>({
    platform: 'darwin',
    window: () => state.window,
    openWindow: () => void state.opens++,
    send: (_w, prompt) => sent.push(prompt),
    destination,
    destinationTimeoutMs,
    openFolder: (folder) => {
      folders.push(folder);
      return openFolder(folder);
    },
    clone: (link, destination, signal) =>
      new Promise<DeepLinkOutcome>((resolve) => {
        clones.push({ link, destination, signal, settle: resolve });
        if (settleOnAbort) signal.addEventListener('abort', () => resolve({ ok: false, canceled: true }));
      }),
    now: () => state.now
  });
  return { state, sent, folders, clones, router };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('deep links: asking', () => {
  it('asks about a folder link once the editor is ready, and offers it again until it is answered', () => {
    const { router, sent, state } = setup();
    expect(router.receive(FOLDER)).toBe(true);
    // The editor has not said it is ready: nothing is sent yet.
    expect(sent).toEqual([]);
    router.ready(state.window!);
    expect(sent).toEqual([{ id: 1, kind: 'folder', folder: '/Users/sam/bakery' }]);
    // A new page says it is ready again: the same prompt, the same ID.
    router.unready(state.window!);
    router.ready(state.window!);
    expect(sent.map((p) => p.id)).toEqual([1, 1]);
  });

  it('brings up a window for a link that arrives with none', () => {
    const { router, state } = setup({ window: null });
    router.receive(FOLDER);
    expect(state.opens).toBe(1);
  });

  it('shows a repository link with the new folder its clone would go in, and nothing else of it', async () => {
    const { router, sent, state } = setup();
    router.ready(state.window!);
    router.receive(REPO);
    await tick();
    expect(sent).toEqual([
      {
        id: 1,
        kind: 'repo',
        url: 'https://github.com/siteorigin/bakery.git',
        host: 'github.com',
        transport: 'https',
        branch: 'main',
        path: 'site',
        page: '/about/',
        destination: '/Users/sam/SiteOrigin/bakery'
      }
    ]);
  });

  it('takes no second link while the first one’s folder is still being decided', async () => {
    let decide!: (dir: string) => void;
    const { router, sent, state } = setup({ destination: () => new Promise<string>((r) => (decide = r)) });
    router.ready(state.window!);
    expect(router.receive(REPO)).toBe(true);
    expect(router.receive(FOLDER)).toBe(false);
    expect(sent).toEqual([]);
    decide('/Users/sam/SiteOrigin/bakery');
    await tick();
    expect(sent.map((p) => [p.id, p.kind])).toEqual([[1, 'repo']]);
  });

  it('keeps to its refusal when the clone’s folder is decided after all, too late', async () => {
    const { router, sent, state, clones } = setup({
      destination: (name) => new Promise<string>((r) => setTimeout(() => r(`/Users/sam/SiteOrigin/${name}`), 30)),
      destinationTimeoutMs: 5
    });
    router.ready(state.window!);
    router.receive(REPO);
    await new Promise((r) => setTimeout(r, 60));
    expect(sent.map((p) => p.kind)).toEqual(['refused']);
    expect(router.pending).toMatchObject({ id: 1, kind: 'refused' });
    expect(await router.answer(1, 'confirm')).toEqual({ ok: false });
    expect(clones).toEqual([]);
  });

  it('says why a repository link came to nothing when its folder takes too long to decide, and takes the next', async () => {
    const { router, sent, state, clones } = setup({ destination: () => new Promise<string>(() => undefined), destinationTimeoutMs: 5 });
    router.ready(state.window!);
    router.receive(REPO);
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toEqual([
      { id: 1, kind: 'refused', reason: 'Your projects folder didn’t answer, so the repository can’t be cloned now.' }
    ]);
    // Confirming it starts nothing; it is set aside like any refused link.
    expect(await router.answer(1, 'confirm')).toEqual({ ok: false });
    expect(clones).toEqual([]);
    expect(router.pending).toBeNull();
    expect(router.receive(FOLDER)).toBe(true);
    expect(sent.map((p) => p.kind)).toEqual(['refused', 'folder']);
  });

  it('says why a link was refused, and starts nothing for it', async () => {
    const { router, sent, state, folders, clones } = setup();
    router.ready(state.window!);
    router.receive('siteorigin://open?folder=%2FUsers%2Fsam&x=1');
    expect(sent).toEqual([{ id: 1, kind: 'refused', reason: expect.stringContaining('"x"') }]);
    // Confirming a refused link (a page that sends the answer itself) does nothing.
    expect(await router.answer(1, 'confirm')).toEqual({ ok: false });
    expect(folders).toEqual([]);
    expect(clones).toEqual([]);
    expect(router.pending).toBeNull();
  });

  it('refuses one bad link a while at most, so a page can’t keep bringing the window up, and still takes good ones', async () => {
    const { router, sent, state } = setup();
    router.ready(state.window!);
    expect(router.receive('siteorigin://open?x=1')).toBe(true);
    expect(await router.answer(1, 'dismiss')).toEqual({ ok: false });
    // Dropped unsaid: receive's false is what keeps the window where it is.
    expect(router.receive('siteorigin://open?x=2')).toBe(false);
    expect(sent.map((p) => p.kind)).toEqual(['refused']);
    expect(router.receive(FOLDER)).toBe(true);
    expect(await router.answer(2, 'dismiss')).toEqual({ ok: false });
    state.now += COOLDOWN_MS;
    expect(router.receive('siteorigin://open?x=3')).toBe(true);
    expect(sent.map((p) => p.kind)).toEqual(['refused', 'folder', 'refused']);
  });

  it('drops a link that arrives while another is being asked about, so the question can’t change under the author', async () => {
    const { router, sent, state } = setup();
    router.ready(state.window!);
    router.receive(FOLDER);
    expect(router.receive(REPO)).toBe(false);
    expect(router.receive('siteorigin://open?folder=%2Fetc')).toBe(false);
    await tick();
    expect(sent.map((p) => p.kind)).toEqual(['folder']);
    expect(router.pending).toEqual({ id: 1, kind: 'folder', folder: '/Users/sam/bakery' });
  });
});

describe('deep links: answering', () => {
  it('opens a folder only once it is confirmed, by the ID it was asked with', async () => {
    const { router, folders, state } = setup();
    router.ready(state.window!);
    router.receive(FOLDER);
    expect(folders).toEqual([]);
    // An answer to an ID never asked about, or asked about earlier, does nothing.
    expect(await router.answer(7, 'confirm')).toEqual({ ok: false });
    expect(folders).toEqual([]);
    expect(await router.answer(1, 'confirm')).toEqual({ ok: true, dir: '/Users/sam/bakery' });
    expect(folders).toEqual(['/Users/sam/bakery']);
    // Answered: confirming again does nothing more.
    expect(await router.answer(1, 'confirm')).toEqual({ ok: false });
    expect(folders).toEqual(['/Users/sam/bakery']);
    // The next link has the next ID: the old one opens nothing of it.
    router.receive('siteorigin://open?folder=%2FUsers%2Fsam%2Fmill');
    expect(await router.answer(1, 'confirm')).toEqual({ ok: false });
    expect(await router.answer(2, 'confirm')).toEqual({ ok: true, dir: '/Users/sam/mill' });
  });

  it('starts nothing on Cancel, and drops every link for a while after it', async () => {
    const { router, folders, clones, sent, state } = setup();
    router.ready(state.window!);
    router.receive(REPO);
    await tick();
    expect(await router.answer(1, 'cancel')).toEqual({ ok: false, canceled: true });
    expect(clones).toEqual([]);
    expect(folders).toEqual([]);
    expect(router.pending).toBeNull();
    // Confirming after Cancel (a stale answer) does nothing.
    expect(await router.answer(1, 'confirm')).toEqual({ ok: false });
    expect(clones).toEqual([]);
    state.now += COOLDOWN_MS - 1;
    expect(router.receive(FOLDER)).toBe(false);
    expect(router.receive(REPO)).toBe(false);
    expect(sent).toHaveLength(1);
    state.now += 1;
    expect(router.receive(FOLDER)).toBe(true);
    expect(sent).toHaveLength(2);
  });

  it('sets a link aside without a cooldown when the editor could not ask about it', async () => {
    const { router, state, folders } = setup();
    router.ready(state.window!);
    router.receive(FOLDER);
    expect(await router.answer(1, 'dismiss')).toEqual({ ok: false });
    expect(folders).toEqual([]);
    expect(router.receive(FOLDER)).toBe(true);
  });

  it('clones a confirmed repository into the folder shown, and says what to open', async () => {
    const { router, clones, state } = setup();
    router.ready(state.window!);
    router.receive(REPO);
    await tick();
    const answer = router.answer(1, 'confirm');
    await tick();
    expect(clones).toHaveLength(1);
    expect(clones[0].destination).toBe('/Users/sam/SiteOrigin/bakery');
    expect(clones[0].link).toMatchObject({
      repo: { url: 'https://github.com/siteorigin/bakery.git' },
      branch: 'main',
      path: 'site',
      page: '/about/'
    });
    expect(router.working).toBe(true);
    // A second Confirm while it clones starts no second clone.
    expect(await router.answer(1, 'confirm')).toEqual({ ok: false });
    clones[0].settle({ ok: true, dir: '/Users/sam/SiteOrigin/bakery', page: '/about/' });
    expect(await answer).toEqual({ ok: true, dir: '/Users/sam/SiteOrigin/bakery', page: '/about/' });
    expect(router.working).toBe(false);
    expect(router.pending).toBeNull();
  });

  it('stops a clone on Cancel, and opens nothing for it', async () => {
    const { router, clones, state } = setup();
    router.ready(state.window!);
    router.receive(REPO);
    await tick();
    const answer = router.answer(1, 'confirm');
    await tick();
    // A Cancel for another ID leaves it be.
    expect(await router.answer(9, 'cancel')).toEqual({ ok: false });
    expect(clones[0].signal.aborted).toBe(false);
    expect(await router.answer(1, 'cancel')).toEqual({ ok: false, canceled: true });
    expect(clones[0].signal.aborted).toBe(true);
    expect(await answer).toEqual({ ok: false, canceled: true });
    // Cancelled while cloning: the cooldown holds too.
    expect(router.receive(FOLDER)).toBe(false);
  });

  it('says where a clone that finished as Cancel reached it is, and opens nothing for it', async () => {
    const { router, clones, state } = setup({ settleOnAbort: false });
    router.ready(state.window!);
    router.receive(REPO);
    await tick();
    const answer = router.answer(1, 'confirm');
    await tick();
    void router.answer(1, 'cancel');
    clones[0].settle({ ok: true, dir: '/Users/sam/SiteOrigin/bakery/site', page: '/about/' });
    expect(await answer).toEqual({ ok: false, canceled: true, kept: '/Users/sam/SiteOrigin/bakery/site' });
  });

  it('says where a clone left what it could not remove when Cancel reached it', async () => {
    const { router, clones, state } = setup({ settleOnAbort: false });
    router.ready(state.window!);
    router.receive(REPO);
    await tick();
    const answer = router.answer(1, 'confirm');
    await tick();
    void router.answer(1, 'cancel');
    clones[0].settle({
      ok: false,
      canceled: true,
      message: 'The clone was canceled. What it had cloned, in /Users/sam/SiteOrigin/bakery, could not be removed.',
      kept: '/Users/sam/SiteOrigin/bakery'
    });
    expect(await answer).toEqual({ ok: false, canceled: true, kept: '/Users/sam/SiteOrigin/bakery' });
  });

  it('says nothing was left by a folder link canceled while its folder was looked at', async () => {
    let found!: (o: DeepLinkOutcome) => void;
    const { router, state } = setup({ openFolder: () => new Promise<DeepLinkOutcome>((r) => (found = r)) });
    router.ready(state.window!);
    router.receive(FOLDER);
    const answer = router.answer(1, 'confirm');
    void router.answer(1, 'cancel');
    found({ ok: true, dir: '/Users/sam/bakery' });
    expect(await answer).toEqual({ ok: false, canceled: true });
  });

  it('opens nothing for a clone that finished after it was called off', async () => {
    const { state } = setup();
    let finish!: (o: DeepLinkOutcome) => void;
    const slow = createDeepLinks<Win>({
      platform: 'darwin',
      window: () => state.window,
      openWindow: () => undefined,
      send: () => undefined,
      destination: async (name) => `/tmp/${name}`,
      openFolder: async () => ({ ok: false }),
      // A clone that ignores the signal, finishing on its own.
      clone: () => new Promise<DeepLinkOutcome>((resolve) => (finish = resolve)),
      now: () => 0
    });
    slow.ready(state.window!);
    slow.receive(REPO);
    await tick();
    const answer = slow.answer(1, 'confirm');
    await tick();
    void slow.answer(1, 'cancel');
    finish({ ok: true, dir: '/tmp/bakery' });
    expect(await answer).toEqual({ ok: false, canceled: true, kept: '/tmp/bakery' });
  });
});

describe('deep links: the window and the app going', () => {
  it('stops a clone when the editor that asked for it reloads or crashes', async () => {
    const { router, clones, state } = setup();
    router.ready(state.window!);
    router.receive(REPO);
    await tick();
    const answer = router.answer(1, 'confirm');
    await tick();
    // Another window's page going is nothing to it.
    router.unready({ id: 2 });
    expect(clones[0].signal.aborted).toBe(false);
    router.unready(state.window!);
    expect(clones[0].signal.aborted).toBe(true);
    expect(await answer).toEqual({ ok: false, canceled: true });
    expect(router.pending).toBeNull();
  });

  it('keeps an unanswered link across a reload, and drops it with the window', () => {
    const { router, state, sent } = setup();
    router.ready(state.window!);
    router.receive(FOLDER);
    router.unready(state.window!);
    expect(router.pending).not.toBeNull();
    state.window = null;
    router.closed({ id: 1 });
    expect(router.pending).toBeNull();
    // A window opened later is not asked about it.
    state.window = { id: 2 };
    router.ready(state.window);
    expect(sent).toHaveLength(1);
  });

  it('stops a clone and takes no more links once the app quits', async () => {
    const { router, clones, state } = setup();
    router.ready(state.window!);
    router.receive(REPO);
    await tick();
    const answer = router.answer(1, 'confirm');
    await tick();
    const cancelled = router.cancelWork();
    expect(clones[0].signal.aborted).toBe(true);
    await cancelled;
    expect(await answer).toEqual({ ok: false, canceled: true });
    router.stop();
    expect(router.receive(FOLDER)).toBe(false);
  });

  it('counts a clone called off with its window as under way until it has stopped, so quitting waits for it', async () => {
    const { router, clones, state } = setup({ settleOnAbort: false });
    router.ready(state.window!);
    router.receive(REPO);
    await tick();
    const answer = router.answer(1, 'confirm');
    await tick();
    state.window = null;
    router.closed({ id: 1 });
    expect(clones[0].signal.aborted).toBe(true);
    expect(router.pending).toBeNull();
    // Still stopping and removing what it made: a quit now (and again) waits for it.
    expect(router.working).toBe(true);
    let quit = false;
    const waiting = router.cancelWork().then(() => (quit = true));
    void router.cancelWork();
    await tick();
    expect(quit).toBe(false);
    clones[0].settle({ ok: false, canceled: true });
    await waiting;
    expect(router.working).toBe(false);
    expect(await answer).toEqual({ ok: false, canceled: true });
  });

  it('drops a link whose window could not be brought up', () => {
    const { router, state } = setup({ window: null });
    router.receive(FOLDER);
    router.windowFailed();
    expect(router.pending).toBeNull();
    expect(state.opens).toBe(1);
  });
});

describe('linkInArgs', () => {
  it('finds the one whole siteorigin: argument of a launch', () => {
    expect(linkInArgs(['/app/SiteOrigin Builder.exe', '--', FOLDER])).toBe(FOLDER);
    expect(linkInArgs(['/app/siteorigin-builder', '--no-sandbox'])).toBeNull();
    expect(linkInArgs(['app', 'SiteOrigin://open?folder=%2Fa%2Fb'])).toBe('SiteOrigin://open?folder=%2Fa%2Fb');
    // Two links, or one inside another argument, is none.
    expect(linkInArgs(['app', FOLDER, REPO])).toBeNull();
    expect(linkInArgs(['app', `--flag=${FOLDER}`])).toBeNull();
  });
});

describe('deep links: logging', () => {
  it('notes why a link was dropped', () => {
    const log = vi.fn();
    const router = createDeepLinks<Win>({
      platform: 'darwin',
      window: () => ({ id: 1 }),
      openWindow: () => undefined,
      send: () => undefined,
      destination: async (n) => n,
      openFolder: async () => ({ ok: false }),
      clone: async () => ({ ok: false }),
      now: () => 0,
      log
    });
    router.receive(FOLDER);
    expect(log).not.toHaveBeenCalled();
    router.receive(FOLDER);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('another is being asked about'));
  });
});

describe('deep links: quitting', () => {
  it('calls off every clone before the app goes, and takes no link while it waits', async () => {
    const { router, clones, state } = setup({ settleOnAbort: false });
    router.ready(state.window!);
    router.receive(REPO);
    await tick();
    void router.answer(1, 'confirm');
    await tick();
    const ending = router.endWork(5000);
    expect(clones[0].signal.aborted).toBe(true);
    // A link that arrives while the clone is still stopping is dropped: nothing starts that the quit would cut off.
    expect(router.receive(REPO)).toBe(false);
    clones[0].settle({ ok: false, canceled: true });
    expect(await ending).toBe(true);
    expect(router.working).toBe(false);
    // A quit called off after the wait leaves links taken again.
    expect(router.receive(REPO)).toBe(true);
  });

  it('starts nothing for a link confirmed while a quit waits', async () => {
    const { router, clones, state } = setup({ settleOnAbort: false });
    router.ready(state.window!);
    router.receive(REPO);
    await tick();
    void router.answer(1, 'confirm');
    await tick();
    // The editor reloads: its clone is called off but still stopping, and the next link is asked about.
    router.unready(state.window!);
    router.ready(state.window!);
    expect(router.receive(REPO)).toBe(true);
    await tick();
    const ending = router.endWork(5000);
    expect(await router.answer(2, 'confirm')).toEqual({ ok: false });
    expect(clones).toHaveLength(1);
    expect(router.pending).toBeNull();
    clones[0].settle({ ok: false, canceled: true });
    expect(await ending).toBe(true);
  });

  it('stops waiting for a clone that doesn’t end in time, so the app still quits', async () => {
    const { router, clones, state } = setup({ settleOnAbort: false });
    router.ready(state.window!);
    router.receive(REPO);
    await tick();
    void router.answer(1, 'confirm');
    await tick();
    expect(await router.endWork(20)).toBe(false);
    expect(clones[0].signal.aborted).toBe(true);
    expect(router.working).toBe(true);
  });
});
