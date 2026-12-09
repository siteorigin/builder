/**
 * The starting points main refused as one was being made (#5142), each with the releases it was checked under, kept
 * while the window is open: every gallery (New project's, the Themes view's, #5145) leaves them out while those releases
 * are what is installed. Any change to them (a rebuild of the same version too) has a starting point asked afresh,
 * since it can draw on another theme's layouts.
 */
import { useMemo, useSyncExternalStore } from 'react';
import { releasesKey } from '@catalogue/index';
import type { StarterId } from '@catalogue/starter-options';
import type { StarterRefusal } from '@shared/api';
import { useStore } from '../store';

let refusals: ReadonlyArray<StarterRefusal & { starter: StarterId }> = [];
const watchers = new Set<() => void>();

/** Remembers that main refused `starter` of `by.themeId` under the releases `by` names. */
export function addStarterRefusal(by: StarterRefusal, starter: StarterId) {
  refusals = [...refusals, { ...by, starter }];
  watchers.forEach((fn) => fn());
}

const watch = (fn: () => void) => {
  watchers.add(fn);
  return () => void watchers.delete(fn);
};

/** The starting points refused under the releases installed now, by theme; worked out again as either changes. */
export function useRefusedStarters(): ReadonlyMap<string, ReadonlySet<string>> {
  const all = useSyncExternalStore(watch, () => refusals);
  const packs = useStore((s) => s.packs);
  return useMemo(() => {
    const map = new Map<string, Set<StarterId>>();
    const now = releasesKey();
    for (const r of all) if (r.releases === now) map.set(r.themeId, new Set([...(map.get(r.themeId) ?? []), r.starter]));
    return map;
  }, [all, packs]); // eslint-disable-line react-hooks/exhaustive-deps -- read again whenever the installed themes change
}
