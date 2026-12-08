import type { ProjectState, ImageValue, AssetRecord } from '@shared/types';
import { assetLabels } from '@shared/asset-order';
import { suppliedDescription } from '@pipeline/sample-content';
import { perfTimed } from '../../lib/perf';

/** The value for a newly chosen image, from the one it replaces: its suggested description, else the old one,
 *  which is then `carried` (flagged until it is checked), and whether it is decorative. A description that came with
 *  the old picture (its suggestion, or a sample photo's) describes that picture alone and is not kept, as asset.replace
 *  does (#2288). */
export function chosen(
  state: ProjectState,
  from: ImageValue,
  assetId: string,
  suggestion?: string
): { value: ImageValue; carried: boolean } {
  const cur = from ?? { assetId: null, alt: '' };
  // A description kept with no image (after Remove) was still written for another picture.
  const kept = cur.alt && !suppliedDescription(state, cur.assetId, cur.alt) ? cur.alt : '';
  return { value: { assetId, alt: suggestion || kept, decorative: cur.decorative }, carried: !suggestion && !!kept };
}

type LibraryLabels = {
  images: readonly AssetRecord[];
  names: Map<string, { name: string; label: string }>;
  twins: Map<string, string>;
};

// Keyed by the library itself, which every change replaces. `written` is how its dates were written, null with none.
const kept = new WeakMap<ProjectState['assets'], { written: string | null; labels: LibraryLabels }>();

/** Everything about this computer that changes how a date reads: its language, formats and time zone. */
const dateStyle = () => {
  const o = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions();
  return [o.locale, o.calendar, o.numberingSystem, o.hourCycle, o.timeZone].join(' ');
};

/** The library's images, their names and what tells same-named ones apart, worked out once for each revision of it. */
export function libraryLabels(assets: ProjectState['assets']): LibraryLabels {
  const last = kept.get(assets);
  if (last && (last.written === null || last.written === dateStyle())) return last.labels;
  const labels = perfTimed('assetLabels', () => {
    const images = Object.values(assets.assets).filter((a) => a.kind === 'image');
    const names = assetLabels(images);
    return { images, names, twins: twinDetails(images, names) };
  });
  kept.set(assets, { written: labels.twins.size ? dateStyle() : null, labels });
  return labels;
}

/** An image's name as the library shows it (with its ID when another image has the same name). */
export const labels = (state: ProjectState, id: string) => {
  const { names, twins } = libraryLabels(state.assets);
  const own = names.get(id);
  const twin = twins.get(id);
  return own && twin ? `${own.name} (${twin})` : own?.label;
};

const added = (iso: string, time: boolean) => {
  const d = new Date(iso);
  const day = `${d.getDate()} ${d.toLocaleString(undefined, { month: 'short' })}`;
  return `added ${day}${time ? `, ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : ''}`;
};

/**
 * What tells pictures with the same name apart, in the author's terms, for each picture that shares its name: the file
 * it came from, else the day it was added (a starter sample or a copy made in Assets has no file of the author's), with
 * the time when that is shared too, and its ID only when nothing else differs. The day comes first, so it survives.
 */
function twinDetails(images: readonly AssetRecord[], named: LibraryLabels['names']): Map<string, string> {
  const groups = new Map<string, AssetRecord[]>();
  for (const a of images) {
    const n = named.get(a.id);
    if (!n || n.label === n.name) continue;
    const k = n.name.toLowerCase();
    groups.set(k, [...(groups.get(k) ?? []), a]);
  }
  const out = new Map<string, string>();
  const unique = (group: AssetRecord[], detail: (a: AssetRecord) => string) => {
    const seen = new Map<string, number>();
    for (const a of group) seen.set(detail(a), (seen.get(detail(a)) ?? 0) + 1);
    return (a: AssetRecord) => seen.get(detail(a)) === 1;
  };
  for (const group of groups.values()) {
    const first = (a: AssetRecord) => a.originalName || added(a.createdAt, false);
    const second = (a: AssetRecord) => (a.originalName ? `${a.originalName}, ${added(a.createdAt, true)}` : added(a.createdAt, true));
    const once = unique(group, first);
    const twice = unique(group, second);
    for (const a of group) out.set(a.id, once(a) ? first(a) : twice(a) ? second(a) : `${second(a)} (${a.id})`);
  }
  return out;
}
