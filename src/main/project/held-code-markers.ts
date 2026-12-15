/**
 * The editor's markers (shared/code-markers.ts) in the project's own code components, held out of an exported editable
 * project's `src/` (#6503). The export takes them out of every component's Svelte; a theme's code gets them back from
 * its canonical document, but a project component's `.svelte` file is its canonical code, so without them a section
 * made unique could no longer be typed over on the canvas. The export keeps each such file's marked code in
 * `siteorigin/code-markers.json`, and the project's first writable opening in SiteOrigin Studio puts it back.
 */
import { promises as fs } from 'node:fs';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { SCHEMA_VERSION } from '@shared/types';
import { withoutCodeMarkers } from '../codecheck';
import { linkOnTheWay } from './draft-assets';
import { atomicWrite, readIfExists, safeJoin, toJson } from './fsutil';

/** Where an exported editable project keeps its own code components' marked code, by source path. */
export const CODE_MARKERS_FILE = 'siteorigin/code-markers.json';

interface HeldCode {
  schemaVersion: number;
  sources: Record<string, string>;
}

type OwnCode = ComponentDefinition & { sourcePath: string; source: string };

/** A project's own code components, whose `.svelte` file is their canonical code. */
const ownCode = (state: ProjectState): OwnCode[] =>
  Object.values(state.components).filter(
    (d): d is OwnCode => d.kind === 'code' && d.owner === 'project' && d.sourcePath !== undefined && d.source !== undefined
  );

/** The same code, whichever line endings a checkout gave it. */
const sameCode = (a: string, b: string) => a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');

/**
 * Hold the marked code of each project component of `handed` (the project the staged copy `dir` hands over) whose
 * file there had its markers taken out. `state` is the project exported, whose components carry them, or whose own
 * folder `project` still holds them (an opening could not put them back). Nothing is written when none did.
 */
export async function holdCodeMarkers(dir: string, state: ProjectState, handed: ProjectState, project: string): Promise<void> {
  const waiting = heldSources((await readHeld(project)) ?? '');
  const sources: Array<[string, string]> = [];
  for (const { id, sourcePath } of ownCode(handed)) {
    const own = state.components[id]?.source;
    if (own === undefined) continue;
    const clean = await withoutCodeMarkers(own);
    const kept = own === clean && Object.hasOwn(waiting, sourcePath) ? waiting[sourcePath] : undefined;
    const marked = typeof kept === 'string' && sameCode(await withoutCodeMarkers(kept), clean) ? kept : own;
    if (clean === marked || (await readIfExists(safeJoin(dir, sourcePath))) !== clean) continue;
    sources.push([sourcePath, marked]);
  }
  if (!sources.length) return;
  const held: HeldCode = { schemaVersion: SCHEMA_VERSION, sources: Object.fromEntries(sources.sort(([a], [b]) => (a < b ? -1 : 1))) };
  await fs.writeFile(safeJoin(dir, CODE_MARKERS_FILE), toJson(held));
}

/** The held file's text, or null when the project at `dir` has no such file of its own: never read through a link, nor from a pipe. */
async function readHeld(dir: string): Promise<string | null> {
  if (await linkOnTheWay(dir, CODE_MARKERS_FILE)) return null;
  const file = safeJoin(dir, CODE_MARKERS_FILE);
  return (await fs.lstat(file).catch(() => null))?.isFile() ? readIfExists(file) : null;
}

/** What the held file says, or none of it when it is not one this app wrote. */
function heldSources(text: string): Record<string, unknown> {
  try {
    const doc = JSON.parse(text) as Partial<HeldCode> | null;
    return doc?.schemaVersion === SCHEMA_VERSION && doc.sources && typeof doc.sources === 'object' ? doc.sources : {};
  } catch {
    return {};
  }
}

/** What an opening made of the held code (restoreCodeMarkers). */
export interface RestoredCode {
  /** The state with the code put back, or the very state given when none was. */
  state: ProjectState;
  /** The components whose code was changed since the export, so their markers could not be put back. */
  changed: string[];
}

/**
 * Put the marked code an export held (holdCodeMarkers) back in the files of `state`'s own components, and remove the
 * held file. Only over the very code the export left there, so nothing but markers ever changes: code a developer has
 * worked on since stays as they wrote it. A file in conflict (`pending`, by path), or that could not be written for
 * sure, keeps the held file for the next opening. Nothing is read or written through a link.
 */
export async function restoreCodeMarkers(
  dir: string,
  state: ProjectState,
  pending: ReadonlySet<string> = new Set()
): Promise<RestoredCode> {
  const none = { state, changed: [] };
  const text = await readHeld(dir);
  if (text === null) return none;
  const held = heldSources(text);
  const components = { ...state.components };
  const changed: string[] = [];
  let restored = false;
  let waiting = false;
  for (const def of ownCode(state)) {
    const kept = Object.hasOwn(held, def.sourcePath) ? held[def.sourcePath] : undefined;
    if (typeof kept !== 'string' || sameCode(kept, def.source) || (await linkOnTheWay(dir, def.sourcePath))) continue;
    if (pending.has(def.sourcePath)) {
      waiting = true;
      continue;
    }
    if (!sameCode(await withoutCodeMarkers(kept), def.source)) {
      changed.push(def.name);
      continue;
    }
    const marked = def.source.includes('\r\n') ? kept.replace(/\r?\n/g, '\r\n') : kept;
    const path = safeJoin(dir, def.sourcePath);
    const unchanged = async () => (await readIfExists(path)) === def.source;
    try {
      // Read again just before it is replaced: an edit saved since the documents were read is kept.
      if (!(await atomicWrite(path, marked, { beforeReplace: unchanged, retryCheck: unchanged, within: dir }))) {
        waiting = true;
        continue;
      }
    } catch {
      waiting = true;
      // Replaced all the same (only its folder could not be flushed), it is the project's code now.
      if ((await readIfExists(path)) !== marked) continue;
    }
    components[def.id] = { ...def, source: marked };
    restored = true;
  }
  if (!waiting) await fs.rm(safeJoin(dir, CODE_MARKERS_FILE), { force: true }).catch(() => undefined);
  return { state: restored ? { ...state, components } : state, changed };
}

/** What the opening says of components whose code was changed since the export (RestoredCode.changed). */
export function changedCodeNote(names: readonly string[]): string | null {
  if (!names.length) return null;
  return names.length === 1
    ? `The code of ${names[0]} was changed after this project was exported, so it was left as it is. Its text can’t be edited on the canvas: edit it in the inspector instead.`
    : `The code of ${names.length} components was changed after this project was exported, so it was left as it is: ${names.join(', ')}. Their text can’t be edited on the canvas: edit it in the inspector instead.`;
}
