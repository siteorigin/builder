import type { EditOperation } from './ops';
import type { AssetRecord } from './types';
import { compareAssetNames } from './asset-order';

/**
 * The author's own groups of library images (#4223): a property listing, a project, a team, an event. A group is a
 * name an image carries (an image can be in several), so a group exists while an image is in it. Renaming or removing a
 * group changes the images' lists of names and never the images themselves. Groups are the editor's: they are saved in
 * siteorigin/assets.json with the image and never reach the website.
 */

/** The longest group name, in characters. */
export const GROUP_NAME_LIMIT = 60;
/** The most groups one image can be in. */
export const GROUPS_PER_IMAGE = 50;

/** A group name as it is kept: trimmed, its runs of spaces made one, in composed form. */
export const cleanGroupName = (name: string): string => name.normalize('NFC').replace(/\s+/gu, ' ').trim();

/**
 * What tells groups apart: "Kitchen" and "kitchen " are the same group, and so are two spellings of one accented letter
 * however it was typed (lowercasing can take a letter apart from its accent, so the key is composed again after).
 */
export const groupKey = (name: string): string => cleanGroupName(name).toLocaleLowerCase('en').normalize('NFC');

/** A name with something to see: a letter, number, mark of punctuation or symbol, not only spaces or zero-width characters. */
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;

/** Why a name can't be a group's, or null when it can. */
export function groupNameProblem(name: string): string | null {
  const clean = cleanGroupName(name);
  if (!VISIBLE.test(clean)) return 'Give the group a name.';
  if ([...clean].length > GROUP_NAME_LIMIT) return `A group name is at most ${GROUP_NAME_LIMIT} characters.`;
  return null;
}

/**
 * The groups an image is in, each once, as cleaned. A record edited by hand into another shape is in none, and a name
 * no group could have (too long, nothing to see) or a second spelling of one already listed is passed over, so a change
 * planned from it never sends one back for the project to refuse. A list edited by hand past GROUPS_PER_IMAGE is kept
 * whole: a change to it is refused rather than losing a group the author never chose to drop.
 */
export function groupsOf(a: Pick<AssetRecord, 'groups'> | undefined): string[] {
  if (!Array.isArray(a?.groups)) return [];
  const kept: string[] = [];
  const keys = new Set<string>();
  for (const g of a.groups) {
    if (typeof g !== 'string' || groupNameProblem(g) || keys.has(groupKey(g))) continue;
    keys.add(groupKey(g));
    kept.push(cleanGroupName(g));
  }
  return kept;
}

export const inGroup = (a: Pick<AssetRecord, 'groups'>, key: string): boolean => groupsOf(a).some((g) => groupKey(g) === key);

export interface AssetGroup {
  key: string;
  /** How the group is shown: the spelling most of its images have, the first of those in character order on a tie. */
  label: string;
  count: number;
}

/** The groups these images are in, by name, each with how many of the images it holds. */
export function assetGroups(images: readonly AssetRecord[]): AssetGroup[] {
  const groups = new Map<string, { count: number; spellings: Map<string, number> }>();
  for (const a of images) {
    const keys = new Set<string>();
    for (const name of groupsOf(a)) {
      const key = groupKey(name);
      if (keys.has(key)) continue;
      keys.add(key);
      const g = groups.get(key) ?? { count: 0, spellings: new Map<string, number>() };
      const spelled = cleanGroupName(name);
      g.count++;
      g.spellings.set(spelled, (g.spellings.get(spelled) ?? 0) + 1);
      groups.set(key, g);
    }
  }
  const raw = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  return [...groups]
    .map(([key, g]) => ({
      key,
      label: [...g.spellings].sort(([x, m], [y, n]) => n - m || raw(x, y))[0][0],
      count: g.count
    }))
    .sort((x, y) => compareAssetNames(x.label, y.label) || raw(x.key, y.key));
}

/** An image's groups after a change, or null when the list stored is already exactly that. */
const update = (a: AssetRecord, next: string[]): EditOperation | null => {
  const stored: unknown = a.groups;
  const same = Array.isArray(stored)
    ? stored.length === next.length && stored.every((g, i) => g === next[i])
    : stored === undefined && !next.length;
  return same ? null : { type: 'asset.update', assetId: a.id, groups: next };
};

/**
 * Put these images in the group named `name` (one already used, matched however it is spelled, keeps its spelling), as
 * one change. Images already in it are left as they are.
 */
export function addToGroupOps(images: readonly AssetRecord[], name: string, all: readonly AssetRecord[]): EditOperation[] {
  const key = groupKey(name);
  const label = assetGroups(all).find((g) => g.key === key)?.label ?? cleanGroupName(name);
  return images.flatMap((a) => {
    const now = groupsOf(a);
    if (now.some((g) => groupKey(g) === key)) return [];
    return [update(a, [...now, label])].filter((o): o is EditOperation => !!o);
  });
}

/** Take these images out of the group, as one change. The images stay in the library. */
export function removeFromGroupOps(images: readonly AssetRecord[], key: string): EditOperation[] {
  return images.flatMap((a) => {
    const now = groupsOf(a);
    const next = now.filter((g) => groupKey(g) !== key);
    return next.length === now.length ? [] : [update(a, next)].filter((o): o is EditOperation => !!o);
  });
}

/**
 * Why a group can't be renamed `name`, or null when it can: a name another group already has would join the two, so
 * it is refused rather than done unasked. A change of spelling alone ("kitchen" to "Kitchen") is a rename.
 */
export function renameGroupProblem(all: readonly AssetRecord[], key: string, name: string): string | null {
  const problem = groupNameProblem(name);
  if (problem) return problem;
  const other = groupKey(name) === key ? undefined : assetGroups(all).find((g) => g.key === groupKey(name));
  return other ? `There is already a group named “${other.label}”.` : null;
}

/** Rename a group on every image in it, as one change; nothing when the name is another group's or not a name. */
export function renameGroupOps(all: readonly AssetRecord[], key: string, name: string): EditOperation[] {
  if (renameGroupProblem(all, key, name)) return [];
  const to = cleanGroupName(name);
  return all.flatMap((a) => {
    const now = groupsOf(a);
    if (!now.some((g) => groupKey(g) === key)) return [];
    const next: string[] = [];
    for (const g of now) {
      const named = groupKey(g) === key ? to : cleanGroupName(g);
      if (!next.some((n) => groupKey(n) === groupKey(named))) next.push(named);
    }
    return [update(a, next)].filter((o): o is EditOperation => !!o);
  });
}

/** Remove a group: every image in it leaves it, as one change, and stays in the library. */
export const removeGroupOps = (all: readonly AssetRecord[], key: string): EditOperation[] => removeFromGroupOps(all, key);
