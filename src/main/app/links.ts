/**
 * siteorigin:// links (#4578): asked about in the editor, and what a confirmed one does.
 */
import { BrowserWindow, app } from 'electron';
import { isAbsolute, join } from 'node:path';
import { homedir } from 'node:os';
import { stat, realpath } from 'node:fs/promises';
import { suggestedProjectsFolder } from '../controller';
import { createDeepLinks, type RepoLink } from '../deep-links';
import { cloneDestination, gitIsPatched, cloneRepository, preTrustProblem } from '../deep-link-clone';
import { CONFIG_FILES } from '../controller/shared';
import { MANIFEST_FILE } from '../project/documents';
import { registerLinuxLinkHandler } from '../linux-link-handler';
import { detectSystemGit } from '../git/system-git';
import { type DeepLinkOutcome, DEEP_LINK_SCHEME } from '@shared/deep-link';
import { trace } from '../trace';
import { untrustWithin } from '../settings';
import { errorText } from '../main-errors';
import { win } from './state';
import { automated } from './launch';
import { logging, mainLog } from './log';
import { started, openEditorWindow } from './commands';

// siteorigin://open links (#4578, deep-links.ts): each asked about in the editor, and done only once it is confirmed.
export const deepLinks = createDeepLinks<BrowserWindow>({
  platform: process.platform,
  window: () => (win && !win.isDestroyed() ? win : null),
  // Never before startup is done: no window may open before then.
  openWindow: () =>
    void started
      .then(() => openEditorWindow())
      .catch((e: unknown) => {
        console.error('The window could not be opened:', e);
        deepLinks.windowFailed();
      }),
  send: (w, prompt) => w.webContents.send('deep-link:request', prompt),
  // Where New Project puts a project, in a folder of its own named after the repository.
  destination: async (name) => cloneDestination(await suggestedProjectsFolder(), name),
  openFolder: (folder) => linkFolder(folder),
  clone: (link, destination, signal) => cloneLink(link, destination, signal),
  now: () => performance.now(),
  log: (m) => (logging ? mainLog.write('warn', m) : console.info(m))
});

/** A confirmed folder link (#4578): opened as Open Project opens a folder, when it is one. */
async function linkFolder(folder: string): Promise<DeepLinkOutcome> {
  const st = await stat(folder).catch(() => null);
  if (!st) return { ok: false, message: `There is no folder at ${folder}.` };
  if (!st.isDirectory()) return { ok: false, message: `${folder} is a file, not a project folder.` };
  return { ok: true, dir: folder };
}

/** A confirmed repository link (#4578): cloned with this computer's own Git into the folder the author was shown. */
/** Null once `signal` is aborted. */
function whenAborted(signal: AbortSignal): Promise<null> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve(null);
    else signal.addEventListener('abort', () => resolve(null), { once: true });
  });
}

async function cloneLink(link: RepoLink, destination: string, signal: AbortSignal): Promise<DeepLinkOutcome> {
  // A Git that will do is looked for past an older one found first; Cancel doesn't wait for the search.
  const git = await Promise.race([detectSystemGit({ accept: gitIsPatched }), whenAborted(signal)]);
  if (!git || signal.aborted) return { ok: false, canceled: true };
  if (git.status !== 'present')
    return {
      ok: false,
      message:
        process.platform === 'darwin'
          ? 'Cloning a repository needs Git, and this Mac doesn’t have it. Install Apple’s command line tools (xcode-select --install in Terminal), then open the link again.'
          : 'Cloning a repository needs Git, and this computer doesn’t have it. Install Git, then open the link again.'
    };
  // An older Git can be made to run a repository's code by the clone itself (CVE-2026-111760), or can't be kept from
  // running hooks set in the person's configuration (gitIsPatched).
  if (!gitIsPatched(git.version))
    return {
      ok: false,
      message:
        process.platform === 'darwin'
          ? `This Mac’s Git (${git.version}) is too old to clone from a link safely. Install the latest Git (from git-scm.com, or with Homebrew), then open the link again.`
          : `This computer’s Git (${git.version}) is too old to clone from a link safely. Update Git to its latest release, then open the link again.`
    };
  trace('link', `cloning ${link.repo.url} into ${destination}`);
  const r = await cloneRepository({
    git: git.path,
    link,
    destination,
    signal,
    // A new folder where a trusted project once was (moved away since) is asked about again, as an unpacked ZIP file is,
    // wherever in it the project is: forgotten before Git writes anything there.
    // Its real path, as trust is recorded under, found without holding the app up on a folder that stopped answering;
    // a folder whose real path can't be found isn't cloned into.
    beforeClone: async (dir) => untrustWithin(await realpath(dir))
  });
  if (!r.ok) return r;
  // What the open reads before the project is trusted follows links: a repository can't point one elsewhere.
  const problem = await preTrustProblem(r.dir, [...CONFIG_FILES, MANIFEST_FILE]);
  if (problem)
    return {
      ok: false,
      message: `The repository was cloned into ${destination}, but ${problem}, so it isn’t opened from the link. Look at it before you open it with Open Project.`,
      kept: destination
    };
  return r;
}

/**
 * Make this app the one siteorigin:// links open (#4578). A packaged build registers itself (macOS also has the scheme
 * in its Info.plist, electron-builder.yml `protocols`); a build run from the source only when SITEORIGIN_DEEP_LINKS=1
 * asks it to, so working on the app never takes links from an installed copy. An automated run never does.
 */
export function registerLinkScheme() {
  if (automated || (!app.isPackaged && process.env.SITEORIGIN_DEEP_LINKS !== '1')) return;
  // An AppImage registers a desktop entry of its own, since the image's is not installed (linux-link-handler.ts).
  const appImage = process.platform === 'linux' ? process.env.APPIMAGE : undefined;
  if (appImage) {
    // A relative XDG_DATA_HOME is ignored, as the base directory specification asks.
    const xdg = process.env.XDG_DATA_HOME;
    const dataHome = xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.local', 'share');
    void registerLinuxLinkHandler({ appImage, dataHome }).catch((e: unknown) => {
      if (logging) mainLog.write('warn', `siteorigin:// links could not be registered with the system: ${errorText(e)}`);
    });
    return;
  }
  try {
    // Windows starts the app with the link after `--`, so nothing in a link is read as one of Chromium's switches. macOS
    // and Linux take no program or arguments: the app's bundle, or its desktop entry, names them.
    const ok =
      process.platform === 'win32'
        ? app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME, process.execPath, app.isPackaged ? ['--'] : [app.getAppPath(), '--'])
        : app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME);
    if (!ok && logging) mainLog.write('warn', 'siteorigin:// links could not be registered with the system.');
  } catch (e) {
    if (logging) mainLog.write('warn', `siteorigin:// links could not be registered with the system: ${errorText(e)}`);
  }
}
