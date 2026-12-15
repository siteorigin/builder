/**
 * Helpers the Controller and its export and publishing coordinators (#3714) share: kept here so neither imports the
 * other for them.
 */
import { app } from 'electron';
import { existsSync, lstatSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { ExportBrowserCheck, ExportNote, ExportResult, ExportStage } from '@shared/api';
import type { ProjectState } from '@shared/types';
import type { PublishRecord } from '../publish-status';
import { brokenPagesStop } from '../export';
import type { ExportedVersion } from '../project/session';
import type { RemoteBinding } from '../remote/binding';
import type { StagedServerBuild } from '../hosting/provider';
import type { HostingPublishMode, HostingBinding } from '@shared/hosting';
import { readIfExists, realPath, sha } from '../project/fsutil';
import { canonicalDir } from '../../runtime/policy';

export const READ_ONLY = 'This project is read-only.';

/** What a publish keeps of the website it sends (#2649), taken as the project is copied. */
export type PublishCapture = Pick<PublishRecord, 'print' | 'authored' | 'history'> & { milestone?: ExportedVersion };

/**
 * Why a review capture or a website export was called off when the author stopped it (Controller.stopReviewCapture,
 * Controller.stopExport), not its project closing.
 */
export const STOPPED = 'stopped';

/** Whether two bindings name the same target at the same host, published the same way. */
export const sameHostingTarget = (a: HostingBinding, b: HostingBinding) =>
  a.connectionId === b.connectionId &&
  a.provider === b.provider &&
  a.accountId === b.accountId &&
  a.kind === b.kind &&
  a.siteId === b.siteId &&
  a.mode === b.mode;

/** Why a website whose pages were opened must not go out (#1534). */
export type BrokenPagesStop = ReturnType<typeof brokenPagesStop>;

/**
 * Where a website built to be published straight to a host goes once it has passed every check (#2492): `out` is the
 * built website in the staging copy, removed once the handoff settles; `live` is the published state it was built from.
 * A full site (#2522) comes with its server build in its parts, inside `within`, the staged project.
 */
export type DeployHandoff = (built: {
  out: string;
  /** The staged copy of the project the website was built from, which the project's publish scripts run in (#4560). */
  project: string;
  server?: { build: StagedServerBuild; within: string };
  live: ProjectState;
  state: ProjectState;
  revision: number;
  /** The day its generated files list dated entries on (#4227), as its delivery is recorded (notePublished). */
  day: string;
  notes: ExportNote[];
  warn: (...messages: string[]) => void;
  sent: PublishCapture;
  browserCheck?: ExportBrowserCheck;
  /**
   * A static website's pages, opened in a browser (#1534) only once it is known to be sent (deployBuilt's checkPages):
   * why it must not go out, or the pages that could not be opened. Absent when they were opened as it was built.
   */
  checkPages?: () => Promise<{ stop: BrokenPagesStop } | { browserCheck?: ExportBrowserCheck }>;
  netlifyForms?: true;
  /** A static website for Cloudflare Pages that carries the handler of its built-in forms in its `_worker.js` (#5509). */
  pagesForms?: true;
  /** A static website for Cloudflare Pages that carries the check of its password protected pages in its `_worker.js` (#5516). */
  pagesRouteGate?: true;
}) => Promise<ExportResult>;

/** Why a website set to run as a server is not published as a static site (#2492, #2522). */
export const HOSTING_WANTS_FULL =
  'This website is set to run as a server in Site settings › Deployment, so it is published with its server code. Publish it with a server, or change it to a static website in Site settings.';

/** Why a static website is not published as a full site (#2522). */
export const HOSTING_WANTS_STATIC =
  'This website is set to be a static website in Site settings › Deployment, so it is published as a static site. Publish it as a static site, or set it to run as a server in Site settings to publish its server code.';

/** Why a static site with a server hook of the author's own is not published (#2798): the hook runs only on a server. */
export const hostingHookNeedsServer = (hook: string): string =>
  `Your site has its own server hook, ${hook}, which runs only on a site with a server, so nothing was published. Check where it publishes now, then publish again.`;

/** Why a static website with a form that sends with the site's built-in form handler (#5503) is not published. */
export const HOSTING_FORMS_NEED_SERVER =
  'Your site has a form that sends with the built-in form handler, which runs only on a site with a server, so nothing was published. Check where it publishes now, then publish again.';

/** What a website set one way and published the other is told. */
export const hostingModeMismatch = (asked: HostingPublishMode): string => (asked === 'full' ? HOSTING_WANTS_STATIC : HOSTING_WANTS_FULL);

/**
 * A website export the author can call off (#1891) until the moment its files are put in place: the signal that calls
 * it off, a way to say which stage it has reached, and that moment.
 */
export interface SiteExportJob {
  signal: AbortSignal;
  stage(stage: ExportStage): void;
  /** The last check has passed and the files move into place now: a stop from here on is too late. */
  commit(): void;
}

/** `work`, or less: settles as soon as `signal` calls it off, leaving the work itself to go on. */
export function untilCalledOff(work: Promise<unknown>, signal?: AbortSignal): Promise<void> {
  if (!signal) return work.then(() => undefined);
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const off = () => resolve();
    signal.addEventListener('abort', off, { once: true });
    work.then(() => resolve(), reject).finally(() => signal.removeEventListener('abort', off));
  });
}

export function resourcesDir(): string {
  return app.isPackaged ? process.resourcesPath : app.getAppPath();
}

/** The files of a project's build configuration, which run as code: what the author trusts (configHash). */
export const CONFIG_FILES = ['package.json', 'package-lock.json', 'vite.config.js', 'vite.config.ts', 'svelte.config.js'] as const;

export type ConfigFiles = Record<(typeof CONFIG_FILES)[number], string | null>;

export async function readConfig(dir: string): Promise<ConfigFiles> {
  const parts = await Promise.all(CONFIG_FILES.map((f) => readIfExists(join(dir, f))));
  return Object.fromEntries(CONFIG_FILES.map((f, i) => [f, parts[i]])) as ConfigFiles;
}

/** Each file told apart from the next, and a missing one from an empty one, whatever the files hold. */
export const hashConfig = (files: ConfigFiles): string => sha(JSON.stringify(CONFIG_FILES.map((f) => files[f])));

export async function configHash(dir: string): Promise<string> {
  return hashConfig(await readConfig(dir));
}

/** Whether two remote bindings are the same connection: the same ID, to the same address and branch. */
export const sameBinding = (a: RemoteBinding, b: RemoteBinding) => a.id === b.id && a.url === b.url && a.branch === b.branch;

/**
 * Would writing `path` write into the folder `dir`? Compared by real path, since a linked parent folder can lead
 * back into the project. Parents that do not exist yet are resolved through the nearest one that does. A link at the
 * path itself counts both ways: a write that replaces it (a ZIP, a review sheet) puts a file where the link is, and one
 * that follows it (atomicWrite) writes the file it leads to.
 */
export function isInside(dir: string, path: string): boolean {
  if (entryInside(dir, path)) return true;
  try {
    return lstatSync(path).isSymbolicLink() && entryInside(dir, realPath(path));
  } catch {
    // Nothing there, or a link that leads nowhere, which no write follows.
    return false;
  }
}

function entryInside(dir: string, path: string): boolean {
  let probe = dirname(path);
  let rest = basename(path);
  while (!existsSync(probe) && dirname(probe) !== probe) {
    rest = join(basename(probe), rest);
    probe = dirname(probe);
  }
  const rel = relative(canonicalDir(dir), join(canonicalDir(probe), rest));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** A website build asked for while the website tools are being set up or reinstalled (#1395). */
export const TOOLS_SETTING_UP = 'SiteOrigin Studio is still setting up the website tools. Wait until it finishes, then try again.';

/** A website build asked for when the website tools are not set up and nothing is setting them up (#1395). */
export const TOOLS_MISSING =
  'The website tools are not set up, so the website cannot be built. Open Project health and choose Reinstall website tools, then try again.';

/** How long a close waits for the code workspace's stopped checks to end before it goes on without them. */
export const CHECKS_END_MS = 10_000;

/** Why a project whose build settings changed outside the app is not built until it is closed and reopened. */
export const TRUST_CHANGED =
  "This project's build settings changed outside SiteOrigin Studio. Close and reopen the project to review and trust them.";
