/**
 * `siteorigin://open` links (#4578) as the main process receives them: from macOS's `open-url`, from the command line
 * the app was started with, or from a second launch's on Windows and Linux. Each is read strictly (shared/deep-link.ts)
 * and, when it is one the app takes, put to the author in the editor before anything of it happens: the editor shows
 * what it would open and where, with Cancel chosen, and only Confirm opens the folder or starts the clone.
 *
 * One link is asked about at a time. Another that arrives meanwhile is dropped, so a page can't swap what the dialog
 * shows under the author's pointer, and after a Cancel every link is dropped for a while (COOLDOWN_MS), so a page
 * can't put the question back up as soon as it is answered. The link stays here: the editor is sent only what it shows
 * and an ID, and answers by that ID, so what is opened is always what was shown.
 *
 * Like the menu's commands (menu-commands.ts), a link that arrives with no window brings one up, and waits for its
 * editor to say it is ready; it is offered again each time the editor says so, until it is answered, and the editor
 * acts on each ID once. Nothing here imports electron: the caller passes how to reach the window and do the work.
 */
import { parseDeepLink, type DeepLink, type DeepLinkAnswer, type DeepLinkOutcome, type DeepLinkPrompt } from '@shared/deep-link';

/** How long every link is dropped after the author cancels one, and every refused link after one is refused. */
export const COOLDOWN_MS = 10_000;
/** How long the folder a clone would go in may take to decide (a projects folder on a share that stopped answering). */
export const DESTINATION_TIMEOUT_MS = 10_000;

export type RepoLink = Extract<DeepLink, { kind: 'repo' }>;

export interface DeepLinkRouterOptions<W> {
  platform: NodeJS.Platform;
  /** The editor window, or null when there is none. */
  window: () => W | null;
  /** Bring up a window. Called only while there is none. */
  openWindow: () => void;
  /** Hand the prompt to the window's editor. */
  send: (w: W, prompt: DeepLinkPrompt) => void;
  /** The new folder a clone of a repository named `name` would go in, decided when the link is asked about. */
  destination: (name: string) => Promise<string>;
  /** Confirmed: the folder link's folder, checked to be one. Never called before Confirm. */
  openFolder: (folder: string) => Promise<DeepLinkOutcome>;
  /** Confirmed: clone the repository into `destination`. Never called before Confirm. */
  clone: (link: RepoLink, destination: string, signal: AbortSignal) => Promise<DeepLinkOutcome>;
  /** A clock that only goes forward, in milliseconds. */
  now: () => number;
  /** Where a dropped or refused link is noted. */
  log?: (message: string) => void;
  /** DESTINATION_TIMEOUT_MS, shorter in tests. */
  destinationTimeoutMs?: number;
}

interface Current {
  id: number;
  link: DeepLink | null;
  /** What the editor is asked; null while the clone's folder is still being decided. */
  prompt: DeepLinkPrompt | null;
  /** Set once confirmed: the work under way, and how to call it off. */
  work?: AbortController;
}

export function createDeepLinks<W>(opts: DeepLinkRouterOptions<W>) {
  let current: Current | null = null;
  /** The window whose editor last said it is ready, until a new page replaces it, it crashes or it goes. */
  let ready: W | null = null;
  let ids = 0;
  let cooldownUntil = -Infinity;
  let refusedUntil = -Infinity;
  let stopped = false;
  /** A quit is waiting for clones to stop (endWork): no link is taken, and none is acted on. */
  let ending = false;
  /**
   * Confirmed work not yet ended, each with how to call it off: kept apart from the link being asked about, which goes
   * as soon as the work is called off, while its clone is still stopping and removing what it made. Quitting waits for
   * all of it.
   */
  const unsettled = new Map<AbortController, Promise<void>>();
  const log = (m: string) => opts.log?.(m);

  const flush = () => {
    // Offered until answered; once confirmed, the editor already has it.
    if (!current?.prompt || current.work) return;
    const w = opts.window();
    if (w && w === ready) opts.send(w, current.prompt);
  };

  /** Call off the work of the link being acted on, if any: the editor that asked for it is gone. */
  const abandon = () => {
    if (!current) return;
    current.work?.abort();
    current = null;
  };

  /** Call off every clone under way, settling once each has ended and removed what it made. */
  const cancelWork = async (): Promise<void> => {
    if (current?.work) abandon();
    for (const work of unsettled.keys()) work.abort();
    await Promise.all(unsettled.values());
  };

  return {
    /** A link arrived: asked about once the editor is ready. False when it was dropped, unasked and unsaid. */
    receive(raw: unknown): boolean {
      if (stopped || ending) return false;
      if (opts.now() < cooldownUntil) {
        log('A siteorigin:// link was dropped: another was canceled moments ago.');
        return false;
      }
      if (current) {
        log('A siteorigin:// link was dropped: another is being asked about.');
        return false;
      }
      const parsed = parseDeepLink(raw, { platform: opts.platform });
      // Refused links come one a while at most, so a page sending them over and over can't keep bringing the window up.
      if (!parsed.ok && opts.now() < refusedUntil) {
        log(`A siteorigin:// link was dropped: another was refused moments ago (${parsed.reason})`);
        return false;
      }
      const id = ++ids;
      if (!opts.window()) opts.openWindow();
      if (!parsed.ok) {
        log(`A siteorigin:// link was refused: ${parsed.reason}`);
        refusedUntil = opts.now() + COOLDOWN_MS;
        current = { id, link: null, prompt: { id, kind: 'refused', reason: parsed.reason } };
        flush();
        return true;
      }
      if (parsed.link.kind === 'folder') {
        current = { id, link: parsed.link, prompt: { id, kind: 'folder', folder: parsed.link.folder } };
        flush();
        return true;
      }
      // Taken now, so a link arriving while the folder is decided is dropped like any other.
      const c: Current = { id, link: parsed.link, prompt: null };
      current = c;
      const { repo, branch, path, page } = parsed.link;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('the projects folder did not answer')),
          opts.destinationTimeoutMs ?? DESTINATION_TIMEOUT_MS
        );
      });
      void Promise.race([opts.destination(repo.name), late])
        .finally(() => clearTimeout(timer))
        .then(
          (destination) => {
            if (current !== c) return;
            c.prompt = {
              id,
              kind: 'repo',
              url: repo.url,
              host: repo.host,
              transport: repo.transport,
              destination,
              ...(branch ? { branch } : {}),
              ...(path ? { path } : {}),
              ...(page ? { page } : {})
            };
            flush();
          },
          (e: unknown) => {
            if (current !== c) return;
            log(`A siteorigin:// link was refused: no folder for its clone (${e instanceof Error ? e.message : String(e)}).`);
            // Said, so the author knows why the link they chose came to nothing.
            c.link = null;
            c.prompt = { id, kind: 'refused', reason: 'Your projects folder didn’t answer, so the repository can’t be cloned now.' };
            flush();
          }
        );
      return true;
    },

    /** The editor answered prompt `id`. Confirm does the work and says what to open; anything else does nothing. */
    async answer(id: number, choice: DeepLinkAnswer): Promise<DeepLinkOutcome> {
      const c = current;
      if (!c?.prompt || c.id !== id) return { ok: false };
      if (choice === 'cancel') {
        cooldownUntil = opts.now() + COOLDOWN_MS;
        // Called off while cloning: the clone stops and removes what it made, and its own answer says so.
        if (c.work) c.work.abort();
        else current = null;
        return { ok: false, canceled: true };
      }
      if (c.work) return { ok: false };
      // Confirmed as the app quits: nothing is started that the quit would cut off.
      if (ending) choice = 'dismiss';
      if (choice === 'dismiss' || !c.link) {
        current = null;
        return { ok: false };
      }
      const work = new AbortController();
      c.work = work;
      const isClone = c.link.kind === 'repo';
      const doing =
        c.link.kind === 'folder'
          ? opts.openFolder(c.link.folder)
          : c.prompt.kind === 'repo'
            ? opts.clone(c.link, c.prompt.destination, work.signal)
            : Promise.resolve<DeepLinkOutcome>({ ok: false });
      unsettled.set(
        work,
        doing.then(
          () => void unsettled.delete(work),
          () => void unsettled.delete(work)
        )
      );
      try {
        const outcome = await doing;
        // Called off meanwhile (Cancel, the editor gone, the app quitting): nothing is opened for it, but a folder the
        // clone left all the same is said.
        if (work.signal.aborted) {
          const kept = !isClone ? undefined : outcome.ok ? outcome.dir : outcome.kept;
          return { ok: false, canceled: true, ...(kept ? { kept } : {}) };
        }
        return outcome;
      } catch (e) {
        return { ok: false, message: e instanceof Error ? e.message : String(e) };
      } finally {
        if (current === c) current = null;
      }
    },

    /** The window's editor has loaded, shows its screen and listens. */
    ready(w: W) {
      ready = w;
      flush();
    },
    /** A new page replaced the window's editor, or it crashed: a clone it asked for has no one to open it, and stops. */
    unready(w: W) {
      if (ready !== w) return;
      ready = null;
      if (current?.work) abandon();
    },
    /** The window closed: the link it was asked in goes with it, and so does any work it started. */
    closed(w: W) {
      if (ready === w) ready = null;
      if (!opts.window()) abandon();
    },
    /** No window could be brought up: the waiting link is dropped. */
    windowFailed() {
      if (!opts.window()) abandon();
    },
    cancelWork,
    /**
     * The app is quitting: call off every clone, waiting until none is left or `ms` has passed, and take no link
     * meanwhile. True when none is left.
     */
    async endWork(ms: number): Promise<boolean> {
      ending = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<void>((r) => (timer = setTimeout(r, ms)));
      try {
        await Promise.race([cancelWork(), late]);
      } finally {
        clearTimeout(timer);
        ending = false;
      }
      return unsettled.size === 0;
    },
    /** The app is quitting: no link is taken from now on, and a clone under way stops. */
    stop() {
      stopped = true;
      abandon();
    },
    /** The prompt waiting for an answer or being acted on, if any. */
    get pending(): DeepLinkPrompt | null {
      return current?.prompt ?? null;
    },
    /** Whether a confirmed link's work is under way, or still stopping after it was called off. */
    get working(): boolean {
      return unsettled.size > 0;
    }
  };
}

/** The `siteorigin:` link among a launch's arguments, if one is there: the whole of one argument. */
export function linkInArgs(argv: readonly string[]): string | null {
  const found = argv.filter((a) => /^siteorigin:/i.test(a));
  return found.length === 1 ? found[0] : null;
}
