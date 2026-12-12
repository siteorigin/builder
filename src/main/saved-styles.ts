/**
 * The personal style library (#5312): Site styles the author saved from any project, kept on this computer in
 * `userData/saved-styles/` beside the saved components, so every project can take them on, and the author's own color
 * schemes (#5601), which Site styles shows among their theme's style variations. One library, one set of names: a color
 * scheme and saved styles never share one.
 *
 * Each entry is one file, `{id}.json`, holding its name and the styles or colors (shared/style-preset.ts). A file is read
 * as a plain file of bounded size and checked whole: a damaged or hand-edited one is left out of the list. Changes go
 * one at a time, and each is written whole beside the old file and renamed over it.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import {
  isColorScheme,
  isSavedStyleId,
  readSavedStyle,
  SAVED_STYLE_NAME_MAX,
  type PresetStyles,
  type SavedColorScheme,
  type SavedSiteStyle,
  type SavedStyle,
  type SchemeColors
} from '@shared/style-preset';
import { readRegularFile } from './packs/files';
import { atomicWrite, removeDurable } from './project/fsutil';

const SUFFIX = '.json';
/** The largest saved style read or written: far more than two hundred styles take. */
const MAX_BYTES = 1024 * 1024;
/** The most saved styles the library lists. */
const MAX_LISTED = 500;

const pathOf = (root: string, id: string) => {
  if (!isSavedStyleId(id)) throw new Error('That saved style is not in your library.');
  return join(root, `${id}${SUFFIX}`);
};

/** Changes to the library, one at a time. */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn);
  queue = run.catch(() => undefined);
  return run;
}

/** Saved style `id`, or null when it is not there to use. */
export async function findSavedStyle(root: string, id: string): Promise<SavedStyle | null> {
  if (!isSavedStyleId(id)) return null;
  const buf = await readRegularFile(pathOf(root, id), MAX_BYTES).catch(() => null);
  if (!buf) return null;
  try {
    return readSavedStyle(JSON.parse(buf.toString('utf8')), id);
  } catch {
    return null;
  }
}

/** The saved styles, by name, damaged ones left out: at most `limit` of them (the list shown), or all (a name check). */
export async function listSavedStyles(root: string, limit = MAX_LISTED): Promise<SavedStyle[]> {
  let names: string[];
  try {
    names = await fs.readdir(root);
  } catch {
    return [];
  }
  const out: SavedStyle[] = [];
  for (const name of names) {
    if (out.length >= limit) break;
    if (!name.endsWith(SUFFIX)) continue;
    const found = await findSavedStyle(root, name.slice(0, -SUFFIX.length));
    if (found) out.push(found);
  }
  return out.sort(
    (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) || b.savedAt.localeCompare(a.savedAt)
  );
}

/** A name as the library keeps it, or null when there is none. */
export function savedStyleName(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const n = name.replace(/\s+/g, ' ').trim();
  return n ? n.slice(0, SAVED_STYLE_NAME_MAX).trim() : null;
}

async function write(root: string, style: SavedStyle): Promise<void> {
  const text = `${JSON.stringify(style, null, 2)}\n`;
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('they are too large to save.');
  if (!readSavedStyle(JSON.parse(text), style.id)) throw new Error('they could not be read back.');
  await atomicWrite(pathOf(root, style.id), text);
}

/** An ID no entry of the library has. */
const newStyleId = () => `ss_${randomBytes(12).toString('hex')}`;

/**
 * Save styles to the library under `name`. Saved styles of the same name (case aside) are replaced, keeping their ID;
 * any other name adds one. Says which it was. A color scheme of that name is never replaced by them.
 */
export function saveStyle(
  root: string,
  input: { name: string; styles: PresetStyles; from?: string; theme: { id: string; name: string } }
): Promise<{ style: SavedSiteStyle; replaced: boolean }> {
  return serial(async () => {
    const name = savedStyleName(input.name);
    if (!name) throw new Error('give them a name.');
    const key = name.toLowerCase();
    const same = (await listSavedStyles(root, Infinity)).find((s) => s.name.toLowerCase() === key);
    if (same && isColorScheme(same)) throw new Error(`your library already has a color scheme called “${same.name}”. Choose another name.`);
    const style: SavedSiteStyle = {
      id: same?.id ?? newStyleId(),
      name,
      savedAt: new Date().toISOString(),
      ...(input.from ? { from: input.from.slice(0, 200) } : {}),
      theme: { id: input.theme.id.slice(0, 100), name: input.theme.name.slice(0, 200) },
      styles: input.styles
    };
    await write(root, style);
    return { style, replaced: !!same };
  });
}

/**
 * Add a color scheme to the library under `name`: refused ('taken') when an entry of that name (case aside) is there
 * already, so adding one never replaces another.
 */
export function saveColorScheme(
  root: string,
  input: { name: string; colors: SchemeColors; from?: string; theme: { id: string; name: string } }
): Promise<SavedColorScheme | 'taken'> {
  return serial(async () => {
    const name = savedStyleName(input.name);
    if (!name) throw new Error('give it a name.');
    const key = name.toLowerCase();
    if ((await listSavedStyles(root, Infinity)).some((s) => s.name.toLowerCase() === key)) return 'taken';
    const scheme: SavedColorScheme = {
      id: newStyleId(),
      name,
      savedAt: new Date().toISOString(),
      ...(input.from ? { from: input.from.slice(0, 200) } : {}),
      theme: { id: input.theme.id.slice(0, 100), name: input.theme.name.slice(0, 200) },
      kind: 'scheme',
      colors: input.colors
    };
    await write(root, scheme);
    return scheme;
  });
}

/**
 * Give color scheme `id` new colors, keeping its ID and name: 'gone' when it is no longer in the library, or is not a
 * color scheme of theme `theme.id` (its colors are that theme's).
 */
export function updateColorScheme(
  root: string,
  id: string,
  input: { colors: SchemeColors; from?: string; theme: { id: string; name: string } }
): Promise<SavedColorScheme | 'gone'> {
  return serial(async () => {
    const was = await findSavedStyle(root, id);
    if (!was || !isColorScheme(was) || was.theme.id !== input.theme.id) return 'gone';
    const scheme: SavedColorScheme = {
      ...was,
      savedAt: new Date().toISOString(),
      ...(input.from ? { from: input.from.slice(0, 200) } : {}),
      theme: { id: was.theme.id, name: input.theme.name.slice(0, 200) },
      colors: input.colors
    };
    await write(root, scheme);
    return scheme;
  });
}

/** Rename saved style `id`. Another saved style already called that is refused. */
export function renameSavedStyle(root: string, id: string, name: string): Promise<'renamed' | 'gone' | 'taken'> {
  return serial(async () => {
    const n = savedStyleName(name);
    const style = await findSavedStyle(root, id);
    if (!style || !n) return 'gone';
    if ((await listSavedStyles(root, Infinity)).some((s) => s.id !== id && s.name.toLowerCase() === n.toLowerCase())) return 'taken';
    if (style.name !== n) await write(root, { ...style, name: n });
    return 'renamed';
  });
}

/** Remove saved style `id` from the library. */
export function removeSavedStyle(root: string, id: string): Promise<'removed' | 'gone'> {
  return serial(async () => {
    if (!(await findSavedStyle(root, id))) return 'gone';
    await removeDurable(pathOf(root, id));
    return 'removed';
  });
}
