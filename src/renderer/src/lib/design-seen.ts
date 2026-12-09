/**
 * The designs the person has seen in the Themes view (#5149), kept on this computer from one launch to the next, so the
 * gallery can mark the ones that appeared since (design-order.ts) and Welcome can say there are some.
 *
 * Null until the Themes view has first been opened: nothing has been seen, and only the designs that appeared recently
 * are New. The Themes view adds every design it shows as it shows them; nothing else does, so a design seen only in
 * New project's gallery is still New in the Themes view. Keys are never dropped: a design that goes out of reach (the
 * catalogue offline, a theme removed) and comes back has been seen.
 *
 * A store of its own, with `subscribe` and `get` for useSyncExternalStore, so every surface that reads it follows a change
 * made by another.
 */
import { useSyncExternalStore } from 'react';

const SEEN_KEY = 'siteorigin.designsSeen';

let cache: { raw: string | null; seen: ReadonlySet<string> | null } | undefined;
const listeners = new Set<() => void>();

function read(): string | null {
  try {
    return globalThis.localStorage?.getItem(SEEN_KEY) ?? null;
  } catch {
    return null;
  }
}

function parse(raw: string | null): ReadonlySet<string> | null {
  if (raw === null) return null;
  try {
    const keys: unknown = JSON.parse(raw);
    return Array.isArray(keys) ? new Set(keys.filter((k): k is string => typeof k === 'string')) : null;
  } catch {
    return null;
  }
}

/** The design keys seen in the Themes view, or null when it has never been opened. The same set until it changes. */
export function seenDesigns(): ReadonlySet<string> | null {
  const raw = read();
  if (!cache || cache.raw !== raw) cache = { raw, seen: parse(raw) };
  return cache.seen;
}

/**
 * Adds `keys` to the designs seen. Nothing added writes nothing: a first visit that showed no design of the catalogue's
 * (offline, say) leaves nothing seen, so the next one doesn't take the whole catalogue for new.
 */
export function markDesignsSeen(keys: Iterable<string>): void {
  const before = seenDesigns();
  const next = new Set(before ?? []);
  for (const k of keys) next.add(k);
  if (next.size === (before?.size ?? 0)) return;
  try {
    globalThis.localStorage?.setItem(SEEN_KEY, JSON.stringify([...next]));
  } catch {
    // Storage full or refused: the designs stay New until it can be written.
    return;
  }
  for (const l of [...listeners]) l();
}

export function subscribeSeenDesigns(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The designs seen, following every change. */
export function useSeenDesigns(): ReadonlySet<string> | null {
  return useSyncExternalStore(subscribeSeenDesigns, seenDesigns);
}
