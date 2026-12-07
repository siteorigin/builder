/**
 * The personal component library (#372): components the author saved from any project, kept on this computer in
 * `userData/saved-components/` so every project can bring them in.
 *
 * Each saved component is a card (`{id}.card.json`) with what the Insert panel shows, and the package it names: the
 * same file Export writes, read back through the package checks when it is used, and never changed once written, so it
 * is stored under its content's digest (`{id}.{digest}.socomponent.json`). Listing reads cards alone, never a package,
 * which may hold megabytes of images. Saving again writes the new package beside the old one and then the card that
 * names it, and only then removes the old package: whatever happens part way, the card names a complete package, the
 * one it describes. Removing takes the card first. A package no card names is swept when its component is next saved or
 * removed. Inserting or removing names the generation the panel showed, so a menu opened before a newer save never
 * acts on that save.
 *
 * Its picture for Insert (#2205) is `{id}.{thumb}.png`, photographed from the project it was saved from once the save
 * has landed. Every save gives the card a new `thumb`, so a picture of the copy saved before never shows for the new
 * one, and a picture is written only while the card still names it: one that lands after the component was removed or
 * saved again writes nothing. Renaming in the library writes a new package generation with the new name and keeps the
 * picture.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { SavedInsertPlace } from '@shared/api';
import { validateOperation } from '@shared/ops';
import { packagedDefinitions, type PackagedDefinition } from '@engine/component-package';
import { COMPONENT_PACKAGE_SUFFIX, MAX_PACKAGE_BYTES, MAX_PACKAGE_DEFINITIONS, decodeComponentPackage } from '@shared/component-package';
import { readLineage, type ComponentLineage } from '@shared/component-lineage';
import { COMPONENT_CATEGORIES, type ComponentCategory } from '@shared/types';
import { readRegularFile } from './packs/files';
import { atomicWrite, removeDurable, sha } from './project/fsutil';

const CARD_SUFFIX = '.card.json';
/** A saved component's ID: also the start of its file names, so nothing else is ever accepted as one. */
const SAVED_ID = /^sc_[A-Za-z0-9]{8,32}$/;
/** A package generation's digest: the start of its content's SHA-256. */
const DIGEST = /^[a-f0-9]{24}$/;
/** The largest card read or written: room for a package's every component and what each renders. */
const MAX_CARD_BYTES = 1024 * 1024;
/** A saved component's picture token: a new one for each save. */
const THUMB = /^[a-f0-9]{16}$/;
const THUMB_SUFFIX = '.png';
/** The largest picture kept or read: far more than a 320 by 200 thumbnail takes. */
const MAX_THUMB_BYTES = 2 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const isPng = (b: Buffer) => b.length > PNG_SIGNATURE.length && b.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
/** The longest name a saved component is given in the library: a project component's own limit. */
export const SAVED_NAME_MAX = 60;
/** The most tags a card keeps: far more than a component is given. */
const MAX_SAVED_TAGS = 40;

/** A saved component, as its card on disk keeps it: what the panel shows, and what it needs to say more. */
export interface SavedCard {
  id: string;
  /** The package generation the card describes (see packagePath). */
  digest: string;
  name: string;
  description?: string;
  /** How it goes into a page: as one of the page's sections, or as an element inside a layout. */
  role: 'section' | 'element';
  /** Its category and tags, as its project had them: the Components tab searches them (#3469). */
  category?: ComponentCategory;
  tags?: string[];
  /** Its package's components, as much as is needed to tell whether it brings code into a project (see codeBrought). */
  definitions: PackagedDefinition[];
  savedAt: string;
  /** The name of the project it was saved from. */
  from?: string;
  /** The project and component it was saved from: saving the same one again replaces it rather than adding another. */
  origin: { projectId: string; definitionId: string };
  /** Where the component came from, as the project it was saved from knew it (#3460). Absent: nothing known. */
  lineage?: ComponentLineage;
  /** The token of its picture (see thumbPath), new with each save; the picture is there once it has been photographed. */
  thumb?: string;
  /** Renamed in the library: saving it again from its project keeps this name rather than the project's. */
  renamed?: true;
}
type Card = SavedCard;

export const isSavedId = (id: unknown): id is string => typeof id === 'string' && SAVED_ID.test(id);
export const isDigest = (d: unknown): d is string => typeof d === 'string' && DIGEST.test(d);
export const isThumbToken = (t: unknown): t is string => typeof t === 'string' && THUMB.test(t);
const thumbPath = (root: string, id: string, thumb: string) => join(root, `${id}.${thumb}${THUMB_SUFFIX}`);
const cardPath = (root: string, id: string) => join(root, `${id}${CARD_SUFFIX}`);
/** Where the package generation `digest` of saved component `id` is. Throws for anything that isn't one. */
export function packagePath(root: string, id: string, digest: string): string {
  if (!isSavedId(id) || !isDigest(digest)) throw new Error('That saved component is not in your library.');
  return join(root, `${id}.${digest}${COMPONENT_PACKAGE_SUFFIX}`);
}
/** The package a card names. */
export const savedPackagePath = (root: string, card: Pick<SavedCard, 'id' | 'digest'>): string => packagePath(root, card.id, card.digest);

const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** One packaged component's summary as a card keeps it, or null when it isn't one. */
function readDefinition(v: unknown): PackagedDefinition | null {
  if (!isRecord(v) || !text(v.id, 200) || !text(v.name, 200) || !text(v.hash, 200)) return null;
  if ((v.owner !== 'theme' && v.owner !== 'project') || (v.kind !== 'managed' && v.kind !== 'code')) return null;
  if (!Array.isArray(v.needs) || v.needs.length > MAX_PACKAGE_DEFINITIONS || !v.needs.every((n) => text(n, 200))) return null;
  return {
    id: v.id as string,
    owner: v.owner,
    kind: v.kind,
    name: v.name as string,
    hash: v.hash as string,
    needs: [...(v.needs as string[])]
  };
}

/** A card read from disk, or null when it is damaged or not one: a hand-edited file never breaks the list. */
function readCard(raw: string, id: string): Card | null {
  let c: unknown;
  try {
    c = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(c) || c.id !== id || !isDigest(c.digest) || !text(c.name, 80) || !(c.name as string).trim() || !text(c.savedAt, 60))
    return null;
  if (c.role !== 'section' && c.role !== 'element') return null;
  if (!Array.isArray(c.definitions) || !c.definitions.length || c.definitions.length > MAX_PACKAGE_DEFINITIONS) return null;
  const definitions = c.definitions.map(readDefinition);
  if (definitions.some((d) => !d)) return null;
  const origin = c.origin;
  if (!isRecord(origin) || !text(origin.projectId, 200) || !text(origin.definitionId, 200)) return null;
  // The component saved is its package's root, which the package always holds: its kind is the saved component's.
  if (!(definitions as PackagedDefinition[]).some((d) => d.id === origin.definitionId)) return null;
  const lineage = c.lineage === undefined ? undefined : readLineage(c.lineage);
  if (lineage === null) return null;
  if (c.description !== undefined && !text(c.description, 1000)) return null;
  if (c.from !== undefined && !text(c.from, 200)) return null;
  if (c.thumb !== undefined && !isThumbToken(c.thumb)) return null;
  if (c.renamed !== undefined && c.renamed !== true) return null;
  if (c.category !== undefined && !COMPONENT_CATEGORIES.includes(c.category as ComponentCategory)) return null;
  if (c.tags !== undefined && (!Array.isArray(c.tags) || c.tags.length > MAX_SAVED_TAGS || !c.tags.every((t) => text(t, 100)))) return null;
  return {
    id,
    digest: c.digest,
    name: c.name as string,
    ...(c.description ? { description: c.description as string } : {}),
    role: c.role,
    ...(c.category ? { category: c.category as ComponentCategory } : {}),
    ...(Array.isArray(c.tags) && c.tags.length ? { tags: [...(c.tags as string[])] } : {}),
    definitions: definitions as PackagedDefinition[],
    savedAt: c.savedAt as string,
    ...(c.from ? { from: c.from as string } : {}),
    origin: { projectId: origin.projectId as string, definitionId: origin.definitionId as string },
    ...(lineage && Object.keys(lineage).length ? { lineage } : {}),
    ...(c.thumb ? { thumb: c.thumb } : {}),
    ...(c.renamed ? { renamed: true as const } : {})
  };
}

/** The card of saved component `id`, read as a plain file of bounded size, or null when there is none to use. */
async function cardOf(root: string, id: string): Promise<Card | null> {
  const buf = await readRegularFile(cardPath(root, id), MAX_CARD_BYTES).catch(() => null);
  return buf ? readCard(buf.toString('utf8'), id) : null;
}

/** Whether the package a card names is there, as a plain file. */
const hasPackage = async (root: string, card: Card) => !!(await fs.lstat(savedPackagePath(root, card)).catch(() => null))?.isFile();

/** Every card in the library whose package is there, damaged ones left out. */
async function cards(root: string): Promise<Card[]> {
  let names: string[];
  try {
    names = await fs.readdir(root);
  } catch {
    return [];
  }
  const out: Card[] = [];
  for (const name of names) {
    if (!name.endsWith(CARD_SUFFIX)) continue;
    const id = name.slice(0, -CARD_SUFFIX.length);
    if (!isSavedId(id)) continue;
    const card = await cardOf(root, id);
    if (card && (await hasPackage(root, card))) out.push(card);
  }
  return out;
}

const byName = (a: Card, b: Card) =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) || a.savedAt.localeCompare(b.savedAt);

/** The saved components, by name. */
export async function listSaved(root: string): Promise<SavedCard[]> {
  return (await cards(root)).sort(byName);
}

/** One saved component, or null once it has gone from the library. */
export async function findSaved(root: string, id: string): Promise<SavedCard | null> {
  if (!isSavedId(id)) return null;
  const card = await cardOf(root, id);
  return card && (await hasPackage(root, card)) ? card : null;
}

/** The ID a component saved from a project has, whenever it is saved: saving it again replaces the earlier copy. */
export const savedIdFor = (projectId: string, definitionId: string): string =>
  `sc_${sha(JSON.stringify([projectId, definitionId])).slice(0, 24)}`;

/** What saving a component writes (see saveToLibrary). */
export interface SaveInput {
  /** The package's text, as buildComponentPackage made it. */
  text: string;
  name: string;
  description?: string;
  role: 'section' | 'element';
  category?: ComponentCategory;
  tags?: string[];
  definitions: PackagedDefinition[];
  /** The project's name, for the row's line. */
  from?: string;
  origin: { projectId: string; definitionId: string };
  /** Where the component came from in its project (lineageOf). */
  lineage?: ComponentLineage;
  /**
   * Update in library (#2205): the generation the panel listed, which this save replaces. Refused (SaveStale) when the
   * component was removed or saved again since, so a stale menu never brings back a removed one or replaces a newer one.
   */
  replaces?: string;
}

/** Changes to the library, one at a time: two saves of one component never interleave their files. */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn);
  queue = run.catch(() => undefined);
  return run;
}

/**
 * Remove the package generations and pictures of saved component `id` other than the ones `keep` names (none kept when
 * it is null), as far as it can: tidying never fails what it follows, and whatever is left is swept next time.
 */
async function sweep(root: string, id: string, keep: Pick<Card, 'digest' | 'thumb'> | null): Promise<void> {
  const names = await fs.readdir(root).catch(() => [] as string[]);
  for (const name of names) {
    if (!name.startsWith(`${id}.`)) continue;
    if (name.endsWith(COMPONENT_PACKAGE_SUFFIX)) {
      const digest = name.slice(id.length + 1, -COMPONENT_PACKAGE_SUFFIX.length);
      if (isDigest(digest) && digest !== keep?.digest) await fs.rm(join(root, name), { force: true }).catch(() => undefined);
    } else if (name.endsWith(THUMB_SUFFIX)) {
      const thumb = name.slice(id.length + 1, -THUMB_SUFFIX.length);
      if (isThumbToken(thumb) && thumb !== keep?.thumb) await fs.rm(join(root, name), { force: true }).catch(() => undefined);
    }
  }
}

/**
 * The package text with its component (the root) given `name`, checked to read back as a package: only the name
 * changes, whatever else the text holds. Throws when it doesn't read back.
 */
export function renamePackageText(text: string, name: string): string {
  const raw: unknown = JSON.parse(text);
  const rootId = isRecord(raw) ? raw.rootId : undefined;
  const defs = isRecord(raw) && Array.isArray(raw.definitions) ? raw.definitions : [];
  const root = defs.find((d: unknown): d is Record<string, unknown> => isRecord(d) && d.id === rootId);
  if (!root) throw new Error('its package could not be read.');
  root.name = name;
  const out = `${JSON.stringify(raw, null, 2)}\n`;
  if (Buffer.byteLength(out) > MAX_PACKAGE_BYTES) throw new Error('its package is too large.');
  decodeComponentPackage(out);
  return out;
}

/** A save, rename or update asked for a generation that is no longer the one the library has (removed, or saved again). */
export class SaveStale extends Error {
  constructor() {
    super('Changed');
  }
}

/** A save no longer wanted when its turn came (the AI request that asked was stopped, #1970): nothing was written. */
export class SaveCanceled extends Error {
  constructor() {
    super('Canceled');
  }
}

/**
 * Save a component to the library: a component saved before from the same project replaces its earlier copy (even
 * renamed since), any other is added. The new package goes in beside the old, then the card that names it, and only
 * then is the old package removed. A card this app couldn't read back is refused before anything is replaced. Says
 * which it was. `stillWanted` is asked as the save's turn comes, before anything is written: false throws SaveCanceled.
 */
export function saveToLibrary(
  root: string,
  input: SaveInput,
  stillWanted?: () => boolean
): Promise<{ card: SavedCard; replaced: boolean }> {
  return serial(async () => {
    if (stillWanted && !stillWanted()) throw new SaveCanceled();
    const id = savedIdFor(input.origin.projectId, input.origin.definitionId);
    const before = await cardOf(root, id);
    const replaced = !!before;
    if (input.replaces !== undefined && before?.digest !== input.replaces) throw new SaveStale();
    // A name given in the library stays: the package is saved under it.
    const name = before?.renamed ? before.name : input.name;
    const tags = (Array.isArray(input.tags) ? input.tags : [])
      .filter((t): t is string => typeof t === 'string' && !!t.trim())
      .slice(0, MAX_SAVED_TAGS)
      .map((t) => t.slice(0, 100));
    const pkgText = name === input.name ? input.text : renamePackageText(input.text, name);
    const card: Card = {
      id,
      digest: sha(pkgText).slice(0, 24),
      name,
      ...(input.description ? { description: input.description.slice(0, 1000) } : {}),
      role: input.role,
      // Kept only as a card can hold them: a definition imported from a package may carry anything here.
      ...(COMPONENT_CATEGORIES.includes(input.category as ComponentCategory) ? { category: input.category } : {}),
      ...(tags.length ? { tags } : {}),
      definitions: input.definitions,
      savedAt: new Date().toISOString(),
      ...(input.from ? { from: input.from.slice(0, 200) } : {}),
      origin: input.origin,
      ...(input.lineage && Object.keys(input.lineage).length ? { lineage: input.lineage } : {}),
      thumb: randomBytes(8).toString('hex'),
      ...(before?.renamed ? { renamed: true as const } : {})
    };
    const cardText = `${JSON.stringify(card, null, 2)}\n`;
    if (Buffer.byteLength(cardText) > MAX_CARD_BYTES || !readCard(cardText, id))
      throw new Error('it needs more components than one saved component can list.');
    // Asked again as the first file is written: the earlier copy was read meanwhile.
    if (stillWanted && !stillWanted()) throw new SaveCanceled();
    await atomicWrite(savedPackagePath(root, card), pkgText);
    await atomicWrite(cardPath(root, id), cardText);
    await sweep(root, id, card);
    return { card, replaced };
  });
}

/**
 * Take a component out of the library: its card first, so it is never listed without its package, then every package
 * it had. With `digest`, only while the card still names that generation: a newer save stays. Says what happened.
 */
export function removeSaved(root: string, id: string, digest?: string): Promise<'removed' | 'changed' | 'gone'> {
  return serial(async () => {
    if (!isSavedId(id)) return 'gone';
    const card = await cardOf(root, id);
    if (!card) {
      // A card that is there but can't be read now can't say which copy it names: nothing is taken.
      if (
        await fs.lstat(cardPath(root, id)).then(
          () => true,
          () => false
        )
      )
        return 'changed';
      await sweep(root, id, null);
      return 'gone';
    }
    if (digest !== undefined && card.digest !== digest) return 'changed';
    await removeDurable(cardPath(root, id));
    await sweep(root, id, null);
    return 'removed';
  });
}

/**
 * Rename generation `digest` of saved component `id` in the library: its package is written again with the new name
 * (inserting it names the component that way, and Export writes that), then its card, which keeps its picture and
 * remembers the name, so saving it again from its project keeps it. `changed` when the library has another generation
 * now, `gone` when it has none.
 */
export function renameSaved(
  root: string,
  id: string,
  digest: string,
  name: string
): Promise<{ result: 'renamed'; card: SavedCard } | { result: 'changed' | 'gone' }> {
  return serial(async () => {
    const n = name.trim();
    if (!n || n.length > SAVED_NAME_MAX)
      throw new Error(n ? `Names can be up to ${SAVED_NAME_MAX} characters.` : 'Enter a component name.');
    const card = isSavedId(id) ? await cardOf(root, id) : null;
    if (!card || !(await hasPackage(root, card))) return { result: 'gone' as const };
    if (card.digest !== digest) return { result: 'changed' as const };
    if (n === card.name) return { result: 'renamed' as const, card };
    const stored = await readRegularFile(savedPackagePath(root, card), MAX_PACKAGE_BYTES);
    // Only the package the card describes is renamed: one changed on disk since is never taken on as the saved copy.
    if (sha(stored).slice(0, 24) !== card.digest) throw new Error('its saved copy has changed on disk. Save it to your library again.');
    const text = renamePackageText(stored.toString('utf8'), n);
    const pkg = decodeComponentPackage(text);
    const next: Card = {
      ...card,
      digest: sha(text).slice(0, 24),
      name: n,
      definitions: packagedDefinitions(pkg.definitions),
      renamed: true
    };
    const cardText = `${JSON.stringify(next, null, 2)}\n`;
    if (Buffer.byteLength(cardText) > MAX_CARD_BYTES || !readCard(cardText, id)) throw new Error('its card could not be written.');
    await atomicWrite(savedPackagePath(root, next), text);
    await atomicWrite(cardPath(root, id), cardText);
    await sweep(root, id, next);
    return { result: 'renamed' as const, card: next };
  });
}

/**
 * Keep `png` as the picture of saved component `id`, only while its card still names picture `thumb`: one photographed
 * for a copy since removed, saved again or replaced writes nothing. Says whether it was kept.
 */
export function keepSavedThumb(root: string, id: string, thumb: string, png: Buffer): Promise<boolean> {
  return serial(async () => {
    if (!isThumbToken(thumb) || !isPng(png) || png.length > MAX_THUMB_BYTES) return false;
    const card = isSavedId(id) ? await cardOf(root, id) : null;
    if (!card || card.thumb !== thumb) return false;
    await atomicWrite(thumbPath(root, id, thumb), png, { durable: false });
    return true;
  });
}

/** The picture `thumb` of saved component `id`, while its card names it and it is there as a PNG, else null. */
export async function readSavedThumb(root: string, id: string, thumb: string): Promise<Buffer | null> {
  if (!isSavedId(id) || !isThumbToken(thumb)) return null;
  const card = await cardOf(root, id);
  if (!card || card.thumb !== thumb) return null;
  const png = await readRegularFile(thumbPath(root, id, thumb), MAX_THUMB_BYTES).catch(() => null);
  return png && isPng(png) ? png : null;
}

/** Whether saved component `id` has its picture `thumb` on disk, as a plain file. */
export const hasSavedThumb = async (root: string, card: Pick<SavedCard, 'id' | 'thumb'>): Promise<boolean> =>
  !!card.thumb && !!(await fs.lstat(thumbPath(root, card.id, card.thumb)).catch(() => null))?.isFile();

/**
 * Where the renderer asked a saved component to go, checked as the place of an ordinary insert is, or null when it
 * isn't one. Never the shared header or footer: Insert never puts a component there.
 */
export function readInsertPlace(v: unknown): SavedInsertPlace | null {
  if (!isRecord(v) || !isRecord(v.owner) || v.owner.kind === 'shell' || (v.parentId !== null && typeof v.parentId !== 'string'))
    return null;
  const checked = validateOperation({
    type: 'node.insert',
    owner: v.owner,
    parentId: v.parentId,
    slot: v.slot,
    index: v.index,
    definitionId: 'saved'
  });
  if (!checked.ok || checked.op.type !== 'node.insert') return null;
  const { owner, slot, index } = checked.op;
  return {
    owner: { kind: owner.kind, id: owner.id },
    parentId: v.parentId as string | null,
    ...(slot !== undefined ? { slot } : {}),
    ...(index !== undefined ? { index } : {})
  };
}
