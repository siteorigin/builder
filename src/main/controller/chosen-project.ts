/**
 * What was chosen or dropped to open, before any project is opened: the pickers, what a file or folder turned out to
 * be, and a project's name read from its manifest.
 */
import type { OpenDialogOptions } from 'electron';
import { existsSync, promises as fs, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { SiteDiscovery, WebsiteStart, WordPressStart } from '@shared/api';
import { aroundChosen, notAProject, NOT_A_PROJECT } from '../near-project';
import { discoverSites } from '../site-discovery';
import { couldNotRead, isSafeId, MANIFEST_FILE, NOT_JSON, type DamagedFile } from '../project/documents';
import { readIfExists } from '../project/fsutil';
import { canonicalDir } from '../../runtime/policy';
import { loadSettings } from '../settings';
import { trace } from '../trace';
import { defaultProjectsFolder, type OpenResult } from './support';
import { wordpressStart } from '../wordpress-start';
import { websiteStart } from '../website-start';
import { identifyImport } from '../import-kind';
import { nativeText as t } from '../i18n';

/**
 * Open project's picker. On macOS one picker takes a project folder, its siteorigin.project.json or a project ZIP file.
 * Windows and Linux cannot mix files and folders in one picker, so theirs takes the file or a ZIP file, and a folder
 * when one is asked for (Welcome's Open project folder).
 */
export function openProjectDialog(folder: boolean): OpenDialogOptions {
  const defaultPath = existsSync(defaultProjectsFolder()) ? defaultProjectsFolder() : undefined;
  if (folder && process.platform !== 'darwin')
    return { title: t('dialogs.project.openFolderTitle'), defaultPath, properties: ['openDirectory'] };
  return {
    title: t('dialogs.project.openTitle'),
    defaultPath,
    properties: process.platform === 'darwin' ? ['openDirectory', 'openFile'] : ['openFile'],
    filters: [{ name: t('dialogs.project.fileType'), extensions: ['json', 'zip'] }]
  };
}

/**
 * Find folder… on a missing recent project (#217): a folder, on every platform. A ZIP file would unpack a new copy, never
 * the folder the project was moved to.
 */
export function findFolderDialog(name: string | undefined): OpenDialogOptions {
  const defaultPath = existsSync(defaultProjectsFolder()) ? defaultProjectsFolder() : undefined;
  const message = name ? t('dialogs.project.findMessage', { name }) : t('dialogs.project.findAnyMessage');
  const title = name ? t('dialogs.project.findTitle', { name }) : t('dialogs.project.findAnyTitle');
  return { title, message, defaultPath, properties: ['openDirectory'] };
}

/**
 * A file dropped on Welcome that Import reads as a WordPress site, for a new project to start from (#3698); what is
 * wrong with one that is damaged (#4106); null for anything else, or one that can't be looked at (what it is then is
 * said as it was before).
 */
export async function droppedWordPress(path: string): Promise<WordPressStart | { damaged: string } | null> {
  const kind = await identifyImport(path).catch(() => null);
  if (!kind) return null;
  // A WordPress backup or dump that is damaged says so (#4106), rather than what else it is not: nothing is made for it.
  if (kind.kind === 'other' && kind.damaged) return { damaged: kind.instead ? `${kind.looks} ${kind.instead}` : kind.looks };
  return wordpressStart(path, kind).catch(() => null);
}
/** A folder dropped on Welcome that Import reads as a plain website starts a new project from it too (#4562). */
export const droppedWebsite = (path: string): Promise<WebsiteStart | null> => websiteStart(path).catch(() => null);

/**
 * What a folder (or a file in one) that is no project, chosen or dropped, is answered with (#4563): the project it is
 * inside, or an exported website, as notAProject says; else the projects and websites it holds further down, to choose
 * from, however few; else why nothing could be opened, saying so when only part of it could be looked through.
 */
export async function chosenFolder(
  path: string,
  signal: AbortSignal,
  dropped: boolean
): Promise<Pick<OpenResult, 'message' | 'nearby' | 'sites'>> {
  const folder = await fs.stat(path).then(
    (s) => s.isDirectory(),
    () => false
  );
  // A file dropped on the window that goes somewhere else (a picture, a PDF) is said to be what it looks like, with
  // where it goes instead, even one inside a project.
  const kind = dropped && !folder ? await identifyImport(path).catch(() => null) : null;
  if (kind?.kind === 'other' && kind.instead) return { message: `${kind.looks} ${kind.instead}` };
  const { dir, said } = await aroundChosen(path);
  if (said) return said;
  if (!folder) return notAProject(path);
  let sites: SiteDiscovery;
  try {
    sites = await discoverSites(dir, { signal });
  } catch {
    // It can't be looked into: notAProject says why, as it does for one chosen with Open project….
    return notAProject(path);
  }
  // Named by the folder's real path, which every site found is inside.
  if (sites.found.length) return { sites };
  return { message: sites.partial ? NOTHING_FOUND_PARTIAL : NOT_A_PROJECT };
}

/** A folder holding no project or website as far as it was looked through, which was not all of it. */
export const NOTHING_FOUND_PARTIAL =
  'That folder is not a SiteOrigin Studio project, and no project or website was found in it, though not all of it could be looked through. Drop or choose the folder of the project or website itself.';

/** Is `path` a ZIP file (a folder that happens to end in .zip is still a folder)? */
export async function isZipFile(path: string): Promise<boolean> {
  if (!/\.zip$/i.test(path)) return false;
  return (await fs.stat(path).catch(() => null))?.isFile() ?? false;
}

/**
 * A project asked for by its folder (a Recent projects card, Duplicate's Open copy) that is no longer there (#809). The
 * author chose no folder, so nothing says it is the wrong kind: the folder, or the project in it, was moved, renamed or
 * deleted. Welcome's list then reads the entry again, and its card offers Find folder….
 */
export function projectNotFound(dir: string): string {
  // A file where the folder was is no folder at all: the folder was not found.
  const isDirectory = (p: string) => statSync(p, { throwIfNoEntry: false })?.isDirectory() === true;
  return isDirectory(dir)
    ? `The project in ${dir} was not found: its ${MANIFEST_FILE} is no longer there. It may have been moved, renamed or deleted.`
    : `The project folder ${dir} was not found. It may have been moved, renamed or deleted.`;
}

/**
 * Read just enough of a project's manifest to name it. A missing, empty, truncated or otherwise unreadable
 * manifest comes back as a message naming the file and folder; nothing is thrown and nothing is changed.
 */
export async function readManifestSummary(
  dir: string
): Promise<{ ok: true; name: string; projectId?: string } | { ok: false; message: string; damaged?: DamagedFile }> {
  const where = `${MANIFEST_FILE} in "${dir}"`;
  let text: string | null;
  try {
    text = await readIfExists(join(dir, MANIFEST_FILE));
  } catch (e) {
    return { ok: false, message: `Could not read ${where}: ${(e as Error).message}` };
  }
  // A manifest that is there but cannot be read is a damaged file, not a folder that is no project.
  if (text === null && existsSync(join(dir, MANIFEST_FILE))) {
    const reason = couldNotRead(MANIFEST_FILE, 'the file could not be opened');
    return {
      ok: false,
      message: `Could not read ${where}: the file could not be opened. The folder was not changed.`,
      damaged: { file: MANIFEST_FILE, reason }
    };
  }
  if (text === null) return { ok: false, message: NOT_A_PROJECT };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    const damaged = { file: MANIFEST_FILE, reason: couldNotRead(MANIFEST_FILE, NOT_JSON) };
    return {
      ok: false,
      message: `${where} is incomplete or damaged, so the project was not opened. If it was copied or downloaded, replace it with a complete copy and try again, or choose another project. The folder was not changed.`,
      damaged
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const damaged = { file: MANIFEST_FILE, reason: couldNotRead(MANIFEST_FILE, 'it is not a valid project file') };
    return {
      ok: false,
      message: `${where} is not a valid project file, so the project was not opened. The folder was not changed.`,
      damaged
    };
  }
  // What the author calls it: its own name (#4144) when it has one, as Recent projects shows it.
  const { name, workingCopyName: own, projectId } = parsed as { name?: unknown; workingCopyName?: unknown; projectId?: unknown };
  const id = isSafeId(projectId) ? { projectId } : {};
  if (typeof own === 'string' && own.trim()) return { ok: true, name: own.trim(), ...id };
  return { ok: true, name: typeof name === 'string' && name.trim() ? name : basename(dir), ...id };
}

/**
 * What choosing the project in `dir` for the missing recent entry `replaces` is answered with when it is another project
 * (#6371), by their IDs, whatever they are called; null when it is the one looked for, another copy of it, or the one
 * the author has agreed to open all the same (`separately`, its ID). Nor is it said of an entry listed without an ID, or
 * of a manifest that can't be read, which opening goes on to explain.
 */
export async function differentProject(dir: string, replaces: string, separately: string | undefined): Promise<OpenResult | null> {
  const sought = (await loadSettings()).recents.find((r) => r.dir === replaces);
  if (!isSafeId(sought?.projectId)) return null;
  const chosen = await readManifestSummary(dir);
  if (!chosen.ok || chosen.projectId === undefined) return null;
  if (chosen.projectId === sought.projectId || chosen.projectId === separately) return null;
  const here = canonicalDir(replaces) === dir;
  trace('open', `not the project looked for, last in ${replaces}: asking before opening it`);
  return {
    ok: false,
    message: `The project in "${dir}" is not the ${sought.name} you were looking for, so it was not opened.`,
    different: { dir, name: chosen.name, projectId: chosen.projectId, looking: { dir: replaces, name: sought.name, here } }
  };
}
