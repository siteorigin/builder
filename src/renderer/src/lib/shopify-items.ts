/**
 * What the editor knows of the connected store's products and collections, by ID (#6870): the title, picture and price
 * each was last shown with, so a row of a Product grid's chosen products, the picker's button and its results all show
 * the same product the same way, and keep showing it after a search moves on. A binding keeps only its product's ID and
 * handle; the rest comes from the store, read through the main process (api.project.shopifyCatalogue) when a row shows
 * a product the editor has not seen yet, and kept per connection (another connection to the same store may see other
 * products). What the store said is asked again when a row showing it is drawn once it is a few minutes old (a product
 * it isn't showing sooner): prices and stock change while an editor is open.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { SHOPIFY_LOOKUP_MAX, type ShopifyCatalogueItem } from '@shared/api';
import type { ShopifyBinding } from '@shared/shopify/connection';
import { api } from '../store';

type Kind = ShopifyBinding['kind'];

/** How long what the store said of a product stands before a row showing it asks again, and of one it isn't showing. */
const FRESH_MS = 5 * 60_000;
const FRESH_GONE_MS = 60_000;

/** By connection, kind and ID: what the store gave, or null once it has said it isn't showing that one. */
const known = new Map<string, ShopifyCatalogueItem | null>();
/** When the store last said it (Date.now()). */
const seen = new Map<string, number>();
/** IDs being read now, and those whose last read failed (the store couldn't be reached or answer). */
const reading = new Set<string>();
const failed = new Map<string, string>();
/** Known ones whose last check failed: asked again when the store of their connection next answers. */
const unchecked = new Set<string>();
/** When each entry last changed, so an answer to an older question never overwrites a newer one (a search's). */
const stamped = new Map<string, number>();
/** By connection: the last time the store answered anything, for whoever is waiting to ask it again. */
const answered = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;
let asked = 0;
let tick = 0;

const keyOf = (connectionId: string, kind: Kind, id: string) => `${connectionId}\n${kind}\n${id}`;
const changed = () => {
  version++;
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const stale = (k: string, now: number) => now - (seen.get(k) ?? now) > (known.get(k) === null ? FRESH_GONE_MS : FRESH_MS);

/** Remembers what the store gave for these, as a search listed them. */
export function rememberItems(connectionId: string, kind: Kind, items: readonly ShopifyCatalogueItem[]) {
  const now = Date.now();
  for (const x of items) {
    const k = keyOf(connectionId, kind, x.id);
    known.set(k, x);
    seen.set(k, now);
    failed.delete(k);
    unchecked.delete(k);
    stamped.set(k, ++tick);
  }
  answered.set(connectionId, ++tick);
  changed();
}

/** What is known of one: the store's item, null when the store isn't showing it, or undefined when not known yet. */
export function knownItem(connectionId: string | null | undefined, kind: Kind, id: string): ShopifyCatalogueItem | null | undefined {
  return connectionId ? known.get(keyOf(connectionId, kind, id)) : undefined;
}

const current = () => version;
/** Re-renders with each change to what is known (and draws as it stands on a server render, a test's static markup). */
export function useKnownItems(): number {
  return useSyncExternalStore(subscribe, current, current);
}

/** When the store of this connection last answered anything: a picker that couldn't reach it tries again then. */
export function useStoreAnswered(connectionId: string | null): number {
  useKnownItems();
  return (connectionId && answered.get(connectionId)) || 0;
}

async function read(opening: string, connectionId: string, kind: Kind, ids: string[]) {
  const keys = ids.map((id) => keyOf(connectionId, kind, id));
  // A failure stands until this answers, so what says it (and its Try again) stays while the store is asked again.
  for (const k of keys) {
    reading.add(k);
    unchecked.delete(k);
  }
  changed();
  const since = ++tick;
  let message: string | null = null;
  let got: Map<string, ShopifyCatalogueItem> | null = null;
  try {
    const r = await api.project.shopifyCatalogue({ kind, ids }, opening, `shopify-items-${++asked}`);
    if (r.ok && r.connectionId === connectionId) got = new Map(r.items.map((x) => [x.id, x]));
    else if (!r.ok && !r.stopped) message = r.message;
  } catch {
    message = 'The store could not answer.';
  }
  const now = Date.now();
  ids.forEach((id, i) => {
    const k = keys[i];
    reading.delete(k);
    // Something newer (a search listing it) has spoken for it since: that stands.
    if ((stamped.get(k) ?? 0) > since) return;
    if (got) {
      known.set(k, got.get(id) ?? null);
      seen.set(k, now);
      failed.delete(k);
    } else if (message && !known.has(k)) failed.set(k, message);
    // What it said last time stays shown when a check of it fails, and is checked again when the store next answers.
    else if (message) unchecked.add(k);
    stamped.set(k, ++tick);
  });
  if (got) answered.set(connectionId, ++tick);
  changed();
  if (got) readAgain({ opening, connectionId }, kind);
}

const readAll = (opening: string, connectionId: string, kind: Kind, ids: readonly string[]) => {
  for (let i = 0; i < ids.length; i += SHOPIFY_LOOKUP_MAX) void read(opening, connectionId, kind, ids.slice(i, i + SHOPIFY_LOOKUP_MAX));
};

/**
 * Asks the store again for every chosen product (or collection) of this connection it couldn't be read for, or
 * checked: when the store has answered something else since (the picker's list, another lookup), so the rows need no
 * Try again of their own and what they show is not left as it was before an outage.
 */
export function readAgain(at: { opening: string | null; connectionId: string }, kind: Kind) {
  if (!at.opening) return;
  const prefix = keyOf(at.connectionId, kind, '');
  const ids = [...failed.keys(), ...unchecked].filter((k) => k.startsWith(prefix) && !reading.has(k)).map((k) => k.slice(prefix.length));
  readAll(at.opening, at.connectionId, kind, [...new Set(ids)]);
}

/** Those of these IDs the store is due to be asked for: not known yet, or known long enough ago to ask again. */
function dueOf(connectionId: string, kind: Kind, ids: readonly string[], now: number): string[] {
  return [...new Set(ids)].filter((id) => {
    const k = keyOf(connectionId, kind, id);
    // One that failed waits for the store to answer something (readAgain), not for the next draw.
    return !reading.has(k) && !failed.has(k) && !unchecked.has(k) && (!known.has(k) || stale(k, now));
  });
}

/** Asks the store for those of these IDs it is due to be asked for (dueOf), a lookup's most at a time. */
export function readDue(at: { opening: string | null; connectionId: string | null }, kind: Kind, ids: readonly string[]) {
  if (at.opening && at.connectionId) readAll(at.opening, at.connectionId, kind, dueOf(at.connectionId, kind, ids, Date.now()));
}

/** What a list of chosen products (or collections) shows while the store is read: whether it is, and why it failed. */
export interface StoreRead {
  reading: boolean;
  /** Why the store couldn't be read for some of them, in its words; null when it could. */
  problem: string | null;
  /** How many of them the store couldn't be read for. */
  unread: number;
  /** Reads again those the store couldn't be read for. */
  retry: () => void;
}

/**
 * Reads what the editor doesn't know yet of these chosen IDs from the connected store, and what it knows that has grown
 * old, and says how that is going. `connectionId` is the connection the bindings were chosen from: null with none, or
 * for a live session's guest, whose host has the store, and nothing is read then.
 */
export function useStoreItems(at: { opening: string | null; connectionId: string | null }, kind: Kind, ids: readonly string[]): StoreRead {
  useKnownItems();
  const { opening, connectionId } = at;
  const want = connectionId ? [...new Set(ids)] : [];
  const keys = connectionId ? want.map((id) => keyOf(connectionId, kind, id)) : [];
  const ask = connectionId ? dueOf(connectionId, kind, want, Date.now()).join(' ') : '';
  useEffect(() => {
    if (ask) readDue({ opening, connectionId }, kind, ask.split(' '));
  }, [ask, opening, connectionId, kind]);
  return {
    reading: keys.some((k) => reading.has(k)),
    problem: keys.map((k) => failed.get(k)).find(Boolean) ?? null,
    unread: keys.filter((k) => failed.has(k)).length,
    retry: () => {
      if (opening && connectionId)
        readAll(
          opening,
          connectionId,
          kind,
          want.filter((_, i) => failed.has(keys[i]))
        );
    }
  };
}
